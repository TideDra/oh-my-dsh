// AGY 1.5.30 embedded workflow API. Adapt asyncio tasks and usage
// accounting to DSH's own child conversations and cancellation lifecycle.
export const PYTHON_WORKFLOW_HARNESS = String.raw`
import ast
import asyncio
import contextvars
import inspect
import itertools
import math
import weakref
import json
import os
import sys
import traceback
import urllib.request
import uuid

_IPC_URL = os.environ["AGY_WF_IPC_URL"]
CONVERSATION_ID = os.environ["AGY_WF_CONV_ID"]
STEP_INDEX = int(os.environ.get("AGY_WF_STEP_INDEX", "0"))
WORKSPACES = tuple(json.loads(os.environ.get("AGY_WF_WORKSPACES", "[]")))
_input = json.load(sys.stdin)
args = _input["args"]
_SCRIPT_SOURCE = _input["source"]
_token = _input["token"]
sys.dont_write_bytecode = True

class WorkflowError(Exception):
    pass


class BudgetExceeded(WorkflowError):
    pass


class ToolError(WorkflowError):
    def __init__(self, tool, message, denied=False, kind=""):
        super().__init__(f"{tool}: {message}")
        self.tool, self.message, self.denied, self.kind = tool, message, bool(denied), kind


def _ipc_post_sync(endpoint, payload):
    data = json.dumps(payload).encode("utf-8")
    req = urllib.request.Request(
        f"{_IPC_URL}{endpoint}",
        data=data,
        headers={"Content-Type": "application/json", "X-Workflow": _token},
        method="POST",
    )
    with urllib.request.build_opener(urllib.request.ProxyHandler({})).open(req, timeout=3600) as resp:
        return json.loads(resp.read().decode("utf-8"))

async def _ipc_post(endpoint, payload):
    loop = asyncio.get_running_loop()
    agent_call = endpoint in ("/agent_once", "/agent_turn")
    if agent_call:
        payload["invocation"] = uuid.uuid4().hex
    try:
        return await loop.run_in_executor(None, _ipc_post_sync, endpoint, payload)
    except asyncio.CancelledError:
        if agent_call:
            # The HTTP call in the executor survives cancellation. Release
            # its DSH child too, before asyncio joins the executor threads.
            try:
                _ipc_post_sync("/agent_cancel", {"invocation": payload["invocation"]})
            except OSError:
                pass
        raise


class Step(dict):
    def __getattr__(self, key):
        if key.startswith("__"):
            raise AttributeError(key)
        return self.get(key)


async def trajectory(last=None, types=None, tools=None, min_index=None, max_index=None):
    params = {}
    for key, val in (("last", last), ("types", types), ("tools", tools),
                     ("min_index", min_index), ("max_index", max_index)):
        if val is None:
            continue
        if key in ("types", "tools"):
            if isinstance(val, str) or not all(isinstance(item, str) for item in val):
                raise ValueError(f"trajectory: {key} must be a list of strings")
            val = list(val)
        else:
            positive = key == "last"
            if type(val) is not int or val < int(positive):
                requirement = "positive" if positive else "non-negative"
                raise ValueError(f"trajectory: {key} must be a {requirement} integer")
        params[key] = val
    reply = await _ipc_post("/trajectory", params)
    if not reply.get("ok"):
        raise WorkflowError(reply.get("error", "trajectory unavailable"))
    return list(map(Step, reply.get("steps", [])))


def log(*args):
    if not args:
        raise TypeError("log: requires at least 1 argument")
    _ipc_post_sync("/log", {"line": " ".join(map(str, args))})


def phase(name):
    _ipc_post_sync("/phase", {"name": str(name)})
    return name


def _empty_usage():
    return dict.fromkeys(("input_tokens", "output_tokens", "cache_read_tokens", "total_tokens"), 0)


_workflow_usage = _empty_usage()
_budgets = contextvars.ContextVar("budgets", default=())
_unused_calls = {}
_unused_agents = {}
_next_id = itertools.count()


class _Limits:
    def __init__(self, tokens, agents, seconds):
        self.max_tokens, self.max_agents, self.max_seconds = tokens, agents, seconds
        self.ids = set()
        self.usage = _empty_usage()

    @property
    def created(self):
        return len(self.ids)

    @property
    def remaining(self):
        if self.max_agents is not None:
            return max(0, self.max_agents - self.created)

    @property
    def remaining_tokens(self):
        if self.max_tokens is not None:
            return max(0, self.max_tokens - self.usage["total_tokens"])

    def agent(self, *args, **kwargs):
        child = agent(*args, **kwargs)
        child.admit((self,))
        return child


def tokens_used(agent_or_scope=None):
    owner = agent_or_scope
    while hasattr(owner, "_target"):
        owner = owner._target
    if owner is None:
        return _workflow_usage.copy()
    if not isinstance(owner, (_Limits, _WorkflowAgentHandle)):
        raise TypeError(f"tokens_used: expected an agent, budget scope, or None, got {type(owner).__name__}")
    return owner.usage.copy()


def _charge(agent, counts):
    if not counts:
        return
    scopes = _budgets.get()
    for record in [_workflow_usage, agent.usage, *(scope.usage for scope in scopes)]:
        for key in record:
            record[key] += counts.get(key, 0)
    for scope in scopes:
        _check_tokens(scope)


def _check_tokens(scope):
    if scope.max_tokens is not None and scope.usage["total_tokens"] > scope.max_tokens:
        raise BudgetExceeded(f"budget of {scope.max_tokens} token(s) spent")


def _discard(job):
    if inspect.iscoroutine(job):
        job.close()
    elif isinstance(job, _Once):
        _unused_calls.pop(job.index, None)
    elif isinstance(job, _WorkflowAgentHandle) and job.mode is None:
        _unused_agents.pop(job.uid, None)
        job.mode = "single"


def _call_budget_factory(factory, limits):
    try:
        params = inspect.signature(factory).parameters.values()
    except (TypeError, ValueError):
        params = ()
    takes_arg = any(p.kind in (p.POSITIONAL_ONLY, p.POSITIONAL_OR_KEYWORD, p.VAR_POSITIONAL)
                    for p in params)
    return factory(limits) if takes_arg else factory()


async def with_budget(awaitable, max_tokens=None, max_agents=None, max_seconds=None, *, timeout=None):
    for key, val in (("max_tokens", max_tokens), ("max_agents", max_agents)):
        if val is not None and (type(val) is not int or val <= 0):
            _discard(awaitable)
            raise ValueError(f"with_budget: {key} must be a positive integer")
    if max_seconds is not None and timeout is not None:
        _discard(awaitable)
        raise ValueError("with_budget: set at most one of max_seconds and timeout")
    limit = max_seconds if timeout is None else timeout
    if limit is not None and (type(limit) not in (float, int) or not math.isfinite(limit) or limit <= 0):
        _discard(awaitable)
        raise ValueError("with_budget: timeout must be a positive number")
    scope = _Limits(max_tokens, max_agents, limit)

    async def run():
        cookie = _budgets.set(_budgets.get() + (scope,))
        try:
            job = awaitable
            if not inspect.isawaitable(job):
                if not callable(job):
                    raise TypeError(f"with_budget: expected an awaitable or callable, got {type(job).__name__}")
                job = _call_budget_factory(job, scope)
                if not inspect.isawaitable(job):
                    raise TypeError(f"with_budget: callable must return an awaitable, got {type(job).__name__}")
            result = await job
            _check_tokens(scope)
            return result
        finally:
            _budgets.reset(cookie)

    if limit is None:
        return await run()
    try:
        return await asyncio.wait_for(run(), limit)
    except (TimeoutError, asyncio.TimeoutError):
        raise BudgetExceeded(f"budget of {limit} s exceeded") from None


class _Once:
    """The workflow API is lazy. All awaits share the first execution."""
    def __init__(self, invoke, name=None, label=None):
        self.invoke = invoke
        self.task = None
        self.name = name
        self.index = next(_next_id)
        if label:
            _unused_calls[self.index] = label

    def __repr__(self):
        return self.name or object.__repr__(self)

    def __await__(self):
        _unused_calls.pop(self.index, None)
        if self.task is None:
            self.task = asyncio.ensure_future(self.invoke())
        return self.task.__await__()


def _mapped(items, fn, concurrent):
    name = "parallel" if concurrent else "pipeline"
    if not callable(fn):
        raise TypeError(f"{name}: fn must be callable")
    batch = list(items)

    def operation(item):
        result = fn(item)
        if not inspect.isawaitable(result):
            raise TypeError(f"{name}: fn must return an awaitable such as agent(...), got {type(result).__name__}")
        return result

    async def run():
        if not concurrent:
            return [await operation(value) for value in batch]
        pending = []
        try:
            for value in batch:
                job = operation(value)
                pending.append((job, asyncio.ensure_future(job)))
            return await asyncio.gather(*(task for _, task in pending))
        except BaseException:
            for job, task in pending:
                if not inspect.iscoroutine(job):
                    _discard(job)
                task.cancel()
            raise
    return _Once(run)


def parallel(items, fn):
    return _mapped(items, fn, True)


def pipeline(items, fn):
    return _mapped(items, fn, False)


def call_tool(name, **args):
    if not isinstance(name, str) or not name:
        raise ValueError("call_tool: name must be a non-empty string")

    async def run():
        res = await _ipc_post("/call_tool", {"name": name, "args": args})
        if not res.get("ok"):
            raise ToolError(name, res.get("error") or "tool call failed", res.get("denied", False), res.get("kind", ""))
        return res.get("output", "")
    label = f"call_tool({name!r})"
    return _Once(run, label, label)


def _prompt(value):
    if not isinstance(value, str) or not value.strip():
        raise ValueError("agent: prompt must be a non-empty string")
    return value


def _snippet(value):
    title = value.strip().splitlines()[0]
    return title[:40] + ("..." if len(title) > 40 else "")


def _schema(schema):
    if schema is None or schema == "":
        raise ValueError("agent: schema is required")
    return schema if isinstance(schema, str) else json.dumps(schema)


class _WorkflowAgentHandle:
    def __init__(self, prompt, schema, role, type_name, workspace, model):
        self.standing = None if prompt is None else _prompt(prompt)
        self.default = None if schema is None else _schema(schema)
        if role is not None and not isinstance(role, str):
            raise ValueError("agent: role must be a string")
        if model is not None and not isinstance(model, str):
            raise ValueError("agent: model must be a string")
        if not isinstance(type_name, str) or not type_name:
            raise ValueError("agent: type_name must be a non-empty string")
        if workspace not in ("inherit", "branch", "share"):
            raise ValueError(f"agent: workspace must be 'inherit', 'branch', or 'share', got {workspace!r}")
        self.options = dict(role=role, type_name=type_name, workspace=workspace, model=model)
        self.uid = next(_next_id)
        self.admit()
        self.usage = _empty_usage()
        self.mode = None
        self._id = self.single_run = None
        self.lock = asyncio.Lock()
        if self.standing:
            _unused_agents[self.uid] = repr(self)

    @property
    def conversation_id(self):
        return self._id

    def __repr__(self):
        if self.standing:
            return f"agent({_snippet(self.standing)!r})"
        if self.options["role"]:
            return "agent(role=%r)" % self.options["role"]
        return "agent()"

    def admit(self, scopes=None):
        budgets = _budgets.get() if scopes is None else scopes
        # Check every scope before spending any allocation.
        for scope in budgets:
            if self.uid not in scope.ids and scope.remaining == 0:
                raise BudgetExceeded(f"budget of {scope.max_agents} agent(s) spent")
        for scope in budgets:
            scope.ids.add(self.uid)

    async def _run(self, prompt, schema):
        async with self.lock:
            once = self.mode == "single"
            payload = dict(self.options, prompt=prompt, schema=schema)
            if not once:
                payload.update(agent_id=self._id, standing_prompt=self.standing)
            try:
                reply = await _ipc_post("/agent_once" if once else "/agent_turn", payload)
            except asyncio.CancelledError:
                self._id = None
                raise
            self._id = reply.get("agent_id") or self._id
            # Native _run_single:379-384 and _TurnPromise._run:464-475
            # raise before result unwrapping. Only delivered results count
            # here. DSH still retains usage of failed calls on the session.
            if not reply.get("ok"):
                raise WorkflowError(reply.get("error") or "workflow agent failed")
            _charge(self, reply.get("usage"))
            return reply.get("result")

    def __await__(self):
        if self.mode == "multi":
            raise TypeError(f"{self!r} was called for turns, so it cannot be awaited as a single-use agent; await its calls instead")
        if self.standing is None:
            raise TypeError(f"{self!r} has no prompt to run; call it for a turn: await a(prompt, schema)")
        _schema(self.default)
        self.mode = "single"
        _unused_agents.pop(self.uid, None)
        if self.single_run is None:
            self.admit()
            self.single_run = asyncio.ensure_future(self._run(self.standing, self.default))
        return self.single_run.__await__()

    def __call__(self, prompt, schema=None):
        if self.mode == "single":
            raise TypeError(f"{self!r} was awaited, which ran it once and ended it; it cannot be called for turns")
        _prompt(prompt)
        requested = _schema(self.default if schema is None else schema)
        if self.mode is None:
            self.admit()
            self.mode = "multi"
            _unused_agents.pop(self.uid, None)
        ref = weakref.ref(self)
        owner = repr(self)

        async def run_turn():
            child = ref()
            if child is None:
                raise WorkflowError(f"{owner} was deleted")
            child.admit()
            return await child._run(prompt, requested)
        return _Once(run_turn, f"{owner}({prompt!r})", f"{owner}({_snippet(prompt)!r})")

    def __del__(self):
        # The DSH host also reaps every registered child on script exit.
        if getattr(self, "mode", None) == "multi" and self._id:
            try:
                asyncio.get_running_loop().call_soon(_close_child, self._id)
            except RuntimeError:
                pass


def _close_child(child_id):
    try:
        _ipc_post_sync("/agent_close", {"agent_id": child_id})
    except OSError:
        pass


def agent(prompt=None, schema=None, role=None, type_name="self", workspace="inherit", model=None):
    return _WorkflowAgentHandle(prompt, schema, role, type_name, workspace, model)


_FILE = "<workflow>"


def _compile():
    tree = ast.parse(_SCRIPT_SOURCE, _FILE, "exec")
    final = None
    if tree.body and isinstance(tree.body[-1], (ast.Return, ast.Expr)):
        final = tree.body.pop().value
    yield compile(tree, _FILE, "exec", flags=ast.PyCF_ALLOW_TOP_LEVEL_AWAIT)
    if final is not None:
        yield compile(ast.Expression(final), _FILE, "eval", flags=ast.PyCF_ALLOW_TOP_LEVEL_AWAIT)


async def _execute(program):
    # DSH additionally admits call_tool through its ordinary tool pipeline.
    scope = {fn.__name__: fn for fn in (agent, tokens_used, with_budget, BudgetExceeded,
             trajectory, log, phase, pipeline, parallel, call_tool, ToolError)}
    scope.update(args=args, CONVERSATION_ID=CONVERSATION_ID, STEP_INDEX=STEP_INDEX, WORKSPACES=WORKSPACES)
    for index, code in enumerate(program):
        value = eval(code, scope)
        if code.co_flags & inspect.CO_COROUTINE:
            value = await value
        if index and value is not None:
            print(repr(value))


def _failure(error):
    frames = [frame for frame in traceback.extract_tb(error.__traceback__) if frame.filename == _FILE]
    why = f" (line {frames[-1].lineno})" if frames else ""
    report = [f"workflow execution failed{why}: {type(error).__name__}: {error}"]
    if frames:
        report.append("Traceback (most recent call last):")
        if len(frames) > 20:
            report.append(f"  ... {len(frames)-20} earlier frames")
        lines = _SCRIPT_SOURCE.splitlines()
        for frame in frames[-20:]:
            report.append(f'  File "{_FILE}", line {frame.lineno}, in {frame.name}')
            if 1 <= frame.lineno <= len(lines):
                report.append("    " + lines[frame.lineno - 1].strip())
    return "\n".join(report)


def _main():
    try:
        code = list(_compile())
    except SyntaxError as e:
        return "workflow syntax error: " + str(e)
    try:
        asyncio.run(_execute(code))
    except (Exception, asyncio.CancelledError) as e:
        return _failure(e)
    label = next(iter(_unused_calls.values()), None) or next(iter(_unused_agents.values()), None)
    if label:
        return f"workflow execution failed: {label} was never awaited"


if __name__ == "__main__":
    failure = _main()
    if failure:
        _ipc_post_sync("/failure", {"error": failure})
        sys.exit(1)

`.trim()
