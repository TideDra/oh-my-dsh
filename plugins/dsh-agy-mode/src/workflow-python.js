/**
 * Python 3 async harness script matching `builtin/skills/run-workflow/SKILL.md`:
 * Exposes `log`, `phase`, `agent`, `parallel`, `pipeline`, `call_tool`, `trajectory`,
 * `ToolError`, `args`, `CONVERSATION_ID`, `STEP_INDEX`, `WORKSPACES`, plus top-level `await`
 * and trailing expression `repr` capture!
 */
export const PYTHON_WORKFLOW_HARNESS = String.raw`
import ast
import asyncio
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
_SCRIPT_FILENAME = os.environ.get("AGY_WF_SCRIPT_NAME", "<workflow>")

class ToolError(Exception):
    def __init__(self, tool, message, denied=False):
        super().__init__(message)
        self.tool = tool
        self.message = message
        self.denied = bool(denied)

class AttrDict(dict):
    def __getattr__(self, key):
        return self.get(key, None)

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

def log(*values):
    line = " ".join(str(v) for v in values)
    _ipc_post_sync("/log", {"line": line})

def phase(name):
    _ipc_post_sync("/phase", {"name": str(name)})

class _WorkflowAgentHandle:
    def __init__(self, prompt=None, schema=None, role=None, type_name="self", workspace="inherit", model=None):
        if workspace not in ("inherit", "branch", "share"):
            raise ValueError(f"agent: workspace must be 'inherit', 'branch', or 'share', got {workspace!r}")
        if model is not None and model not in ("inherit", "flash_lite", "flash", "pro"):
            raise ValueError(f"agent: unknown model tier {model!r}")
        self._standing_prompt = prompt
        self._default_schema = schema
        self._role = role
        self._type_name = type_name or "self"
        self._workspace = workspace or "inherit"
        self._model = model or "inherit"
        self._mode = None  # "awaited" | "called"
        self._once_task = None
        self._agent_id = None
        self._turn_lock = asyncio.Lock()

    @property
    def conversation_id(self):
        return None if self._turn_lock.locked() else self._agent_id

    async def _run_single(self):
        if self._default_schema is None:
            raise ValueError("agent() requires schema when awaited directly")
        res = await _ipc_post("/agent_once", {
            "prompt": self._standing_prompt or "",
            "schema": self._default_schema,
            "role": self._role,
            "type_name": self._type_name,
            "workspace": self._workspace,
            "model": self._model,
        })
        self._agent_id = res.get("agent_id")
        if not res.get("ok"):
            raise RuntimeError(res.get("error") or "workflow agent failed")
        return res.get("result")

    def __await__(self):
        if self._mode == "called":
            raise RuntimeError("An agent cannot be both called and awaited")
        self._mode = "awaited"
        if self._once_task is None:
            self._once_task = asyncio.ensure_future(self._run_single())
        return self._once_task.__await__()

    def __call__(self, prompt, schema=None):
        if self._mode == "awaited":
            raise RuntimeError("An agent cannot be both awaited and called")
        self._mode = "called"
        eff_schema = schema if schema is not None else self._default_schema
        if eff_schema is None:
            raise ValueError("agent call requires a schema")
        async def _turn():
            async with self._turn_lock:
                previous_id, self._agent_id = self._agent_id, None
                res = await _ipc_post("/agent_turn", {
                    "agent_id": previous_id,
                    "standing_prompt": self._standing_prompt,
                    "prompt": prompt,
                    "schema": eff_schema,
                    "role": self._role,
                    "type_name": self._type_name,
                    "workspace": self._workspace,
                    "model": self._model,
                })
                if res.get("agent_id"):
                    self._agent_id = res["agent_id"]
                if not res.get("ok"):
                    raise RuntimeError(res.get("error") or "workflow agent turn failed")
                return res.get("result")
        return _turn()

def agent(prompt=None, schema=None, role=None, type_name="self", workspace="inherit", model=None):
    return _WorkflowAgentHandle(prompt=prompt, schema=schema, role=role, type_name=type_name, workspace=workspace, model=model)

async def parallel(items, fn):
    coros = [asyncio.ensure_future(fn(item)) for item in items]
    try:
        return await asyncio.gather(*coros)
    except Exception:
        for c in coros:
            if not c.done():
                c.cancel()
        raise

async def pipeline(items, fn):
    results = []
    for item in items:
        results.append(await fn(item))
    return results

async def call_tool(name, **tool_args):
    res = await _ipc_post("/call_tool", {"name": name, "args": tool_args})
    if not res.get("ok"):
        raise ToolError(name, res.get("error") or "tool call failed", denied=res.get("denied", False))
    return res.get("output", "")

async def trajectory(last=None, types=None, tools=None, min_index=None, max_index=None):
    res = await _ipc_post("/trajectory", {
        "last": last,
        "types": types,
        "tools": tools,
        "min_index": min_index,
        "max_index": max_index,
    })
    return [AttrDict(s) for s in res.get("steps", [])]

async def _execute_user_workflow():
    tree = ast.parse(_SCRIPT_SOURCE, filename=_SCRIPT_FILENAME, mode="exec")
    trailing_expr = None
    if tree.body and isinstance(tree.body[-1], ast.Expr):
        trailing_expr = tree.body.pop().value

    fn_def = ast.AsyncFunctionDef(
        name="__agy_wf_body__",
        args=ast.arguments(posonlyargs=[], args=[], kwonlyargs=[], kw_defaults=[], defaults=[]),
        body=tree.body or [ast.Pass()],
        decorator_list=[],
    )
    if trailing_expr is not None:
        fn_def.body.append(ast.Return(value=trailing_expr))
    mod = ast.Module(body=[fn_def], type_ignores=[])
    ast.fix_missing_locations(mod)

    ns = {
        "__name__": "__workflow__",
        "log": log,
        "phase": phase,
        "agent": agent,
        "parallel": parallel,
        "pipeline": pipeline,
        "call_tool": call_tool,
        "trajectory": trajectory,
        "ToolError": ToolError,
        "args": args,
        "CONVERSATION_ID": CONVERSATION_ID,
        "STEP_INDEX": STEP_INDEX,
        "WORKSPACES": WORKSPACES,
    }
    exec(compile(mod, _SCRIPT_FILENAME, "exec"), ns, ns)
    val = await ns["__agy_wf_body__"]()
    if val is not None:
        print(repr(val))

if __name__ == "__main__":
    try:
        asyncio.run(_execute_user_workflow())
    except Exception as e:
        frames = [f for f in traceback.extract_tb(e.__traceback__) if f.filename == _SCRIPT_FILENAME]
        line = getattr(e, "lineno", None) or (frames[-1].lineno if frames else 1)
        print(f"workflow execution failed (line {line}): {type(e).__name__}: {e}", file=sys.stderr)
        if frames:
            print("Traceback (most recent call last):", file=sys.stderr)
            lines = _SCRIPT_SOURCE.splitlines()
            for frame in frames:
                name = "<module>" if frame.name == "__agy_wf_body__" else frame.name
                print(f'  File "{_SCRIPT_FILENAME}", line {frame.lineno}, in {name}', file=sys.stderr)
                if 1 <= frame.lineno <= len(lines):
                    print("    " + lines[frame.lineno-1].strip(), file=sys.stderr)
        sys.exit(1)
`.trim()
