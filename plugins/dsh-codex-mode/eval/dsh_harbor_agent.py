"""Harbor 0.22.0 custom agent adapters for DeepSeek Harness (DSH):
- `DshCreatorAgent`: Baseline DSH Creator (`preset-cordis`) mode (`eval/dsh-creator-headless.patch.yml`)
- `DshCodexAgent`: Candidate `@local/dsh-codex-mode` (`headless.patch.yml`)

Both adapters:
1. Run `dsh --profile headless --patch ... --permission-mode danger-full-access --approval-policy never`
   inside the isolated task container using the mounted Node.js + DSH runtime (or auto-provisioned Node 22 fallback).
2. Route model requests to `OPENAI_BASE_URL` (`http://host.docker.internal:4141/v1`) + `gpt-6.3-astra` + `reasoningEffort: high`.
3. Export both the live NDJSON stream (`/logs/agent/dsh-stream.jsonl`), the decompressed full DSH v4 session log
   (`/logs/agent/dsh-session.jsonl` — compatible with FrontierHarness `usage_details.py:_dsh`), and an ATIF v1.7
   `trajectory.json` with token metrics in `AgentContext` (even if the agent times out mid-run!).
"""

from __future__ import annotations

import asyncio
import json
import shlex
import urllib.parse
from datetime import datetime, timezone
from pathlib import Path, PurePosixPath
from typing import Any, override

from harbor.agents.installed.base import BaseInstalledAgent, with_prompt_template
from harbor.agents.installed.codex import Codex as _HarborCodexAgent
from harbor.agents.model_connection import ModelConnectionSpec
from harbor.environments.base import BaseEnvironment
from harbor.models.agent.context import AgentContext
from harbor.models.trajectories import (
    Agent,
    FinalMetrics,
    Metrics,
    Observation,
    ObservationResult,
    Step,
    ToolCall,
    Trajectory,
)
from harbor.models.trial.paths import EnvironmentPaths
from harbor.utils.trajectory_utils import format_trajectory_json

_DECOMPRESS_JS = r"""
const fs = require('node:fs');
const path = require('node:path');
const zlib = require('node:zlib');

function findFiles(dir, suffix, out = []) {
  if (!fs.existsSync(dir)) return out;
  for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, ent.name);
    if (ent.isDirectory()) findFiles(full, suffix, out);
    else if (ent.name.endsWith(suffix)) out.push(full);
  }
  return out;
}

const dshHome = process.env.DSH_HOME || '/tmp/dsh-home';
const sessionsDir = path.join(dshHome, 'sessions');
const zstdFiles = findFiles(sessionsDir, '.jsonl.zstd').sort();
const plainFiles = findFiles(sessionsDir, '.jsonl').filter(f => !f.endsWith('.zstd')).sort();
const allExportedDir = '/logs/agent/dsh-all-sessions';
fs.mkdirSync(allExportedDir, { recursive: true });

const allLogs = [];
let idx = 0;
for (const zf of zstdFiles) {
  try {
    const text = zlib.zstdDecompressSync(fs.readFileSync(zf)).toString('utf8');
    const sessDirName = path.basename(path.dirname(zf));
    const base = path.basename(zf, '.zstd');
    const outName = `${String(++idx).padStart(2, '0')}__${sessDirName}__${base}`;
    fs.writeFileSync(path.join(allExportedDir, outName), text);
    allLogs.push({ file: zf, text });
  } catch {}
}
for (const pf of plainFiles) {
  try {
    const text = fs.readFileSync(pf, 'utf8');
    const sessDirName = path.basename(path.dirname(pf));
    const outName = `${String(++idx).padStart(2, '0')}__${sessDirName}__${path.basename(pf)}`;
    fs.writeFileSync(path.join(allExportedDir, outName), text);
    allLogs.push({ file: pf, text });
  } catch {}
}

if (allLogs.length > 0) {
  // Select the root session (`origin !== "subagent"`), falling back to the earliest created session!
  let rootEntry = allLogs[0];
  for (const item of allLogs) {
    const firstLine = item.text.split('\n').find(l => l.trim().length > 0);
    if (!firstLine) continue;
    try {
      const hdr = JSON.parse(firstLine);
      const data = hdr.data || hdr;
      if (data.origin !== 'subagent' && !data.parentSession) {
        rootEntry = item;
        break;
      }
    } catch {}
  }
  fs.writeFileSync('/logs/agent/dsh-session.jsonl', rootEntry.text);
}
""".strip()


def _extract_text_blocks(content: Any) -> str:
    if isinstance(content, str):
        return content
    if not isinstance(content, list):
        return ""
    parts: list[str] = []
    for block in content:
        if not isinstance(block, dict):
            continue
        btype = block.get("type")
        if btype == "text" and isinstance(block.get("text"), str):
            parts.append(block["text"])
        elif btype == "image":
            parts.append("[image]")
    return "\n".join(p for p in parts if p)


def _extract_reasoning_blocks(content: Any) -> str | None:
    if not isinstance(content, list):
        return None
    parts: list[str] = []
    for block in content:
        if isinstance(block, dict) and block.get("type") in ("reasoning", "thinking"):
            txt = block.get("text") or block.get("thinking")
            if isinstance(txt, str) and txt.strip():
                parts.append(txt)
    return "\n\n".join(parts) if parts else None


def _iso_from_ms(ts: Any) -> str | None:
    if isinstance(ts, (int, float)) and ts > 0:
        return (
            datetime.fromtimestamp(ts / 1000.0, tz=timezone.utc)
            .isoformat(timespec="milliseconds")
            .replace("+00:00", "Z")
        )
    if isinstance(ts, str) and ts:
        return ts
    return None




def _task_slug_from_logs_dir(logs_dir: Path) -> str:
    trial_dir_name = logs_dir.parent.name if logs_dir.parent else logs_dir.name
    if "__" in trial_dir_name:
        return trial_dir_name.split("__", 1)[0]
    return trial_dir_name or "default"


def _with_trial_prefix(base_url: str, task_slug: str) -> str:
    parsed = urllib.parse.urlsplit(base_url)
    path = parsed.path or ""
    if path.startswith("/trial/"):
        return base_url
    safe_slug = urllib.parse.quote(task_slug, safe="._-")
    if not path.startswith("/"):
        path = "/" + path
    new_path = f"/trial/{safe_slug}{path}"
    return urllib.parse.urlunsplit(
        (parsed.scheme, parsed.netloc, new_path, parsed.query, parsed.fragment)
    )


class _BaseDshHarborAgent(BaseInstalledAgent):
    SUPPORTS_ATIF: bool = True
    MODEL_CONNECTION = ModelConnectionSpec(default_provider="openai")

    _PATCH_PATH: str = "/opt/dsh-codex-mode/headless.patch.yml"
    _PROXY_PATCH_PATH: str = "/opt/dsh-codex-mode/eval/local-proxy.patch.yml"
    _AGENT_NAME: str = "dsh"
    _DEFAULT_VERSION: str = "0.2.2-rc.1"

    def __init__(
        self,
        *args: Any,
        patch_path: str | None = None,
        reasoning_effort: str = "high",
        tool_mode: str = "auto",
        **kwargs: Any,
    ) -> None:
        super().__init__(*args, **kwargs)
        self._patch_path = patch_path or self._PATCH_PATH
        self._reasoning_effort = reasoning_effort
        self._tool_mode = tool_mode

    @override
    def get_version_command(self) -> str | None:
        return (
            "LD_LIBRARY_PATH=/opt/host-libs:${LD_LIBRARY_PATH:-} "
            "PATH=/opt/node/bin:$PATH "
            "node /opt/dsh-runtime/node_modules/@deepseek-ai/dsh/lib/bin.js --version"
        )

    @override
    def parse_version(self, stdout: str) -> str:
        lines = [ln.strip() for ln in stdout.strip().splitlines() if ln.strip()]
        return lines[-1] if lines else self._DEFAULT_VERSION

    @override
    async def install(self, environment: BaseEnvironment) -> None:
        check = await environment.exec(
            command=(
                "export LD_LIBRARY_PATH=/opt/host-libs:${LD_LIBRARY_PATH:-}; "
                "if [ -x /opt/node/bin/node ] && /opt/node/bin/node --version >/dev/null 2>&1; then exit 0; fi; "
                "if command -v node >/dev/null 2>&1 && "
                "[ \"$(node -p 'process.versions.node.split(\".\")[0]')\" -ge 22 ]; then exit 0; fi; "
                "exit 1"
            )
        )
        if check.return_code != 0:
            await self.ensure_system_dependencies(environment, ("curl", "xz-utils"))
            await self.exec_as_root(
                environment,
                command=(
                    "set -euo pipefail; "
                    "ARCH=$(uname -m); "
                    "if [ \"$ARCH\" = \"aarch64\" ]; then NARCH=arm64; else NARCH=x64; fi; "
                    "mkdir -p /opt/node && "
                    "curl -fsSL https://nodejs.org/dist/v22.14.0/node-v22.14.0-linux-${NARCH}.tar.xz "
                    "| tar -xJ --strip-components=1 -C /opt/node"
                ),
            )

    @override
    @with_prompt_template
    async def run(
        self,
        instruction: str,
        environment: BaseEnvironment,
        context: AgentContext,
    ) -> None:
        escaped_instruction = shlex.quote(instruction)
        model_id = (self.model_name or "gpt-6.3-astra").split("/")[-1]
        access = self.model_connection

        remote_dsh_home = "/tmp/dsh-eval-home"
        agent_dir = EnvironmentPaths.agent_dir.as_posix()

        env: dict[str, str] = {
            "DSH_HOME": remote_dsh_home,
            "DSH_RUNTIME_ROOT": "/opt/dsh-runtime",
            "DSH_TELEMETRY_DISABLED": "1",
            "DSH_EVAL_MODEL": model_id,
            "DSH_REASONING_EFFORT": self._reasoning_effort,
            "DSH_CODEX_TOOL_MODE": self._tool_mode,
            "OPENAI_API_KEY": access.api_key or self._get_env("OPENAI_API_KEY") or "sk-1234",
            "DSH_TRIAL_BASE_URL": _with_trial_prefix(
                (
                    access.configured_base_url
                    or self._get_env("OPENAI_BASE_URL")
                    or "http://host.docker.internal:4141/v1"
                ),
                _task_slug_from_logs_dir(self.logs_dir),
            ),
            "OPENAI_BASE_URL": (
                access.configured_base_url
                or self._get_env("OPENAI_BASE_URL")
                or "http://host.docker.internal:4141/v1"
            ),
        }

        remote_dsh_home = f"{agent_dir}/dsh-home"
        env["DSH_HOME"] = remote_dsh_home

        export_script_quoted = shlex.quote(_DECOMPRESS_JS)

        try:
            await self.exec_as_agent(
                environment,
                command=(
                    "export LD_LIBRARY_PATH=/opt/host-libs:${LD_LIBRARY_PATH:-}; "
                    "export PATH=/opt/node/bin:$PATH; "
                    f"mkdir -p {shlex.quote(agent_dir)} {shlex.quote(remote_dsh_home)}; "
                    f"printf %s {escaped_instruction} > /tmp/dsh-instruction.txt; "
                    "node /opt/dsh-runtime/node_modules/@deepseek-ai/dsh/lib/bin.js "
                    "--profile headless "
                    f"--patch {shlex.quote(self._patch_path)} "
                    f"--patch {shlex.quote(self._PROXY_PATCH_PATH)} "
                    "--permission-mode danger-full-access "
                    "--approval-policy never "
                    "--json - < /tmp/dsh-instruction.txt "
                    f"2>&1 | tee {shlex.quote(agent_dir)}/dsh-stream.jsonl"
                ),
                env=env,
            )
        finally:
            try:
                await asyncio.shield(
                    self.exec_as_agent(
                        environment,
                        command=(
                            "export LD_LIBRARY_PATH=/opt/host-libs:${LD_LIBRARY_PATH:-}; "
                            "export PATH=/opt/node/bin:$PATH; "
                            "_dsh_pat='@deepseek-ai/[d]sh/lib/bin\\.js'; "
                            "for _p in $(pgrep -f \"$_dsh_pat\" 2>/dev/null || true); do "
                            "  [ \"$_p\" = \"$$\" ] || kill -TERM \"$_p\" 2>/dev/null || true; "
                            "done; "
                            "for _i in 1 2 3 4 5 6 7 8 9 10; do "
                            "  _alive=0; "
                            "  for _p in $(pgrep -f \"$_dsh_pat\" 2>/dev/null || true); do "
                            "    [ \"$_p\" = \"$$\" ] || { _alive=1; break; }; "
                            "  done; "
                            "  [ \"$_alive\" = 0 ] && break; "
                            "  sleep 0.2; "
                            "done; "
                            "for _p in $(pgrep -f \"$_dsh_pat\" 2>/dev/null || true); do "
                            "  [ \"$_p\" = \"$$\" ] || kill -KILL \"$_p\" 2>/dev/null || true; "
                            "done; "
                            f"mkdir -p {shlex.quote(agent_dir)}; "
                            f"node -e {export_script_quoted}; "
                            f"rm -rf {shlex.quote(remote_dsh_home)}"
                        ),
                        env=env,
                    )
                )
            except BaseException:
                self.logger.debug("Best-effort DSH session decompression failed", exc_info=True)

    @override
    def populate_context_post_run(self, context: AgentContext) -> None:
        session_file = self.logs_dir / "dsh-session.jsonl"
        stream_file = self.logs_dir / "dsh-stream.jsonl"

        if not session_file.exists():
            zstd_candidates = sorted(self.logs_dir.rglob("*.jsonl.zstd"))
            if zstd_candidates:
                try:
                    import zstandard  # type: ignore

                    dctx = zstandard.ZstdDecompressor()
                    with open(zstd_candidates[-1], "rb") as fh:
                        reader = dctx.stream_reader(fh)
                        session_file.write_bytes(reader.read())
                except Exception:
                    try:
                        import subprocess

                        subprocess.run(
                            [
                                "node",
                                "-e",
                                "const fs=require('node:fs'),zlib=require('node:zlib');"
                                "fs.writeFileSync(process.argv[2],zlib.zstdDecompressSync(fs.readFileSync(process.argv[1])));",
                                str(zstd_candidates[-1]),
                                str(session_file),
                            ],
                            check=True,
                            timeout=15,
                        )
                    except Exception:
                        self.logger.debug("Host-side zstd fallback decompression failed", exc_info=True)

        total_fresh_input = 0
        total_cached_input = 0
        total_cache_write = 0
        total_output = 0
        api_calls = 0

        steps: list[Step] = []
        session_id: str | None = None

        if session_file.exists():
            raw_events: list[dict[str, Any]] = []
            for line in session_file.read_text(errors="replace").splitlines():
                line = line.strip()
                if not line:
                    continue
                try:
                    ev = json.loads(line)
                    if isinstance(ev, dict):
                        raw_events.append(ev)
                except json.JSONDecodeError:
                    continue

            tool_results_by_call_id: dict[str, str] = {}
            for ev in raw_events:
                if ev.get("type") == "session":
                    session_id = ev.get("id") or (ev.get("data") or {}).get("id")
                elif ev.get("type") == "tool/result":
                    data = ev.get("data") or {}
                    msg = data.get("message") or {}
                    src = msg.get("source") or {}
                    cid = src.get("callId") or data.get("callId")
                    if cid:
                        tool_results_by_call_id[str(cid)] = _extract_text_blocks(
                            msg.get("content")
                        )

            step_idx = 1
            for ev in raw_events:
                etype = ev.get("type")
                ts = _iso_from_ms(ev.get("ts") or ev.get("timestamp"))
                data = ev.get("data") if isinstance(ev.get("data"), dict) else {}

                if etype == "system/message":
                    msg = data.get("message") or {}
                    txt = _extract_text_blocks(msg.get("content"))
                    if txt:
                        steps.append(
                            Step(
                                step_id=step_idx,
                                timestamp=ts,
                                source="system",
                                message=txt,
                            )
                        )
                        step_idx += 1
                elif etype == "user/message":
                    src = data.get("source") or {}
                    if src.get("kind") == "user":
                        txt = _extract_text_blocks(data.get("content"))
                        steps.append(
                            Step(
                                step_id=step_idx,
                                timestamp=ts,
                                source="user",
                                message=txt,
                            )
                        )
                        step_idx += 1
                elif etype == "assistant/message":
                    msg = data.get("message") or {}
                    usage = data.get("usage") if isinstance(data.get("usage"), dict) else {}
                    fresh = int(usage.get("inputTokens") or 0)
                    cached = int(usage.get("cacheReadTokens") or 0)
                    cwrite = int(usage.get("cacheWriteTokens") or 0)
                    out_tok = int(usage.get("outputTokens") or 0)

                    # Note: in pi-ai openai-responses, inputTokens is non-cached fresh input;
                    # total prompt tokens = fresh + cached + cacheWrite.
                    prompt_tok = fresh + cached + cwrite
                    if prompt_tok or out_tok:
                        api_calls += 1
                        total_fresh_input += fresh + cwrite
                        total_cached_input += cached
                        total_cache_write += cwrite
                        total_output += out_tok

                    content = msg.get("content") or []
                    txt = _extract_text_blocks(content)
                    reasoning = _extract_reasoning_blocks(content)

                    tool_calls: list[ToolCall] = []
                    obs_results: list[ObservationResult] = []
                    if isinstance(content, list):
                        for blk in content:
                            if isinstance(blk, dict) and blk.get("type") == "tool-call":
                                cid = str(blk.get("id") or "")
                                tname = str(blk.get("name") or "unknown")
                                targs = blk.get("arguments")
                                if not isinstance(targs, dict):
                                    targs = {"raw": targs}
                                tool_calls.append(
                                    ToolCall(
                                        tool_call_id=cid,
                                        function_name=tname,
                                        arguments=targs,
                                    )
                                )
                                obs_results.append(
                                    ObservationResult(
                                        source_call_id=cid,
                                        content=tool_results_by_call_id.get(
                                            cid, "[no tool output recorded]"
                                        ),
                                    )
                                )

                    step_metrics = (
                        Metrics(
                            prompt_tokens=prompt_tok or None,
                            completion_tokens=out_tok or None,
                            cached_tokens=cached or None,
                            extra={"cache_write_tokens": cwrite} if cwrite else None,
                        )
                        if (prompt_tok or out_tok)
                        else None
                    )

                    steps.append(
                        Step(
                            step_id=step_idx,
                            timestamp=ts,
                            source="agent",
                            model_name=(self.model_name or "gpt-6.3-astra").split("/")[-1],
                            reasoning_effort=self._reasoning_effort,
                            message=txt,
                            reasoning_content=reasoning,
                            tool_calls=tool_calls or None,
                            observation=(
                                Observation(results=obs_results) if obs_results else None
                            ),
                            metrics=step_metrics,
                            llm_call_count=1 if (prompt_tok or out_tok) else 0,
                        )
                    )
                    step_idx += 1

        elif stream_file.exists():
            # Fallback to live stream if session file was not flushed on hard kill
            for line in stream_file.read_text(errors="replace").splitlines():
                line = line.strip()
                if not line:
                    continue
                try:
                    ev = json.loads(line)
                except json.JSONDecodeError:
                    continue
                if not isinstance(ev, dict):
                    continue
                if ev.get("type") == "session" and not session_id:
                    session_id = ev.get("sessionId")
                elif ev.get("type") == "status" and ev.get("phase") == "step_end":
                    usage = ev.get("usage") or {}
                    fresh = int(usage.get("inputTokens") or 0)
                    cached = int(usage.get("cacheReadTokens") or 0)
                    cwrite = int(usage.get("cacheWriteTokens") or 0)
                    out_tok = int(usage.get("outputTokens") or 0)
                    if fresh or cached or cwrite or out_tok:
                        api_calls += 1
                        total_fresh_input += fresh + cwrite
                        total_cached_input += cached
                        total_cache_write += cwrite
                        total_output += out_tok

        total_prompt = total_fresh_input + total_cached_input

        # Also aggregate subagent token usage & count from `dsh-all-sessions/*.jsonl` when Multi-Agent V2 spawns children!
        subagent_sessions_count = 0
        subagent_api_calls = 0
        subagent_fresh_input = 0
        subagent_cached_input = 0
        subagent_output = 0
        all_sessions_dir = self.logs_dir / "dsh-all-sessions"
        if all_sessions_dir.exists():
            for child_log in sorted(all_sessions_dir.glob("*.jsonl")):
                lines = [ln.strip() for ln in child_log.read_text(errors="replace").splitlines() if ln.strip()]
                if not lines:
                    continue
                try:
                    hdr = json.loads(lines[0])
                    hdata = hdr.get("data") if isinstance(hdr.get("data"), dict) else hdr
                    cid = hdr.get("id") or hdata.get("id")
                    if cid and session_id and str(cid) == str(session_id):
                        continue
                    if hdata.get("origin") != "subagent" and not hdata.get("parentSession"):
                        continue
                except Exception:
                    continue
                subagent_sessions_count += 1
                for ln in lines:
                    try:
                        ev = json.loads(ln)
                    except Exception:
                        continue
                    if ev.get("type") == "assistant/message":
                        ed = ev.get("data") or {}
                        u = ed.get("usage") if isinstance(ed.get("usage"), dict) else {}
                        f = int(u.get("inputTokens") or 0)
                        c = int(u.get("cacheReadTokens") or 0)
                        cw = int(u.get("cacheWriteTokens") or 0)
                        o = int(u.get("outputTokens") or 0)
                        if f or c or cw or o:
                            subagent_api_calls += 1
                            subagent_fresh_input += f + cw
                            subagent_cached_input += c
                            subagent_output += o

        context.n_input_tokens = total_prompt + subagent_fresh_input + subagent_cached_input
        context.n_cache_tokens = total_cached_input + subagent_cached_input
        context.n_output_tokens = total_output + subagent_output

        if steps:
            final_metrics = FinalMetrics(
                total_prompt_tokens=(total_prompt + subagent_fresh_input + subagent_cached_input) or None,
                total_completion_tokens=(total_output + subagent_output) or None,
                total_cached_tokens=(total_cached_input + subagent_cached_input) or None,
                total_steps=len(steps),
                extra={
                    "api_calls": api_calls,
                    "total_cache_write_tokens": total_cache_write,
                    "subagent_sessions_count": subagent_sessions_count,
                    "subagent_api_calls": subagent_api_calls,
                    "subagent_prompt_tokens": subagent_fresh_input + subagent_cached_input,
                    "subagent_output_tokens": subagent_output,
                },
            )
            traj = Trajectory(
                schema_version="ATIF-v1.7",
                session_id=session_id,
                agent=Agent(
                    name=self.name(),
                    version=self.version() or self._DEFAULT_VERSION,
                    model_name=(self.model_name or "gpt-6.3-astra").split("/")[-1],
                ),
                steps=steps,
                final_metrics=final_metrics,
            )
            try:
                (self.logs_dir / "trajectory.json").write_text(
                    format_trajectory_json(traj.to_json_dict())
                )
            except Exception:
                self.logger.debug("Failed to write DSH ATIF trajectory.json", exc_info=True)


class DshCreatorAgent(_BaseDshHarborAgent):
    """Baseline: DeepSeek Harness Creator (`preset-cordis`) mode."""

    _PATCH_PATH = "/opt/dsh-codex-mode/eval/dsh-creator-headless.patch.yml"
    _AGENT_NAME = "dsh-creator"

    @staticmethod
    @override
    def name() -> str:
        return "dsh-creator"


class DshCodexAgent(_BaseDshHarborAgent):
    """Candidate: DeepSeek Harness Codex CLI-aligned mode (`@local/dsh-codex-mode`)."""

    _PATCH_PATH = "/opt/dsh-codex-mode/headless.patch.yml"
    _AGENT_NAME = "dsh-codex"

    @staticmethod
    @override
    def name() -> str:
        return "dsh-codex"


class CodexReferenceAgent(_HarborCodexAgent):
    """Reference: Official OpenAI Codex CLI 0.177.4 with per-trial wire capture and timeout-safe session recovery."""

    @override
    def _build_effective_config(self, openai_base_url: str | None = None) -> dict[str, Any]:
        cfg = (
            super()._build_effective_config(openai_base_url)
            if openai_base_url
            else super()._build_effective_config()
        )
        provider = cfg.get("model_provider")
        providers = cfg.get("model_providers")
        if isinstance(provider, str) and isinstance(providers, dict):
            entry = providers.get(provider)
            if isinstance(entry, dict):
                base_url = openai_base_url or entry.get("base_url")
                if base_url:
                    entry["base_url"] = _with_trial_prefix(
                        base_url, _task_slug_from_logs_dir(self.logs_dir)
                    )
        return cfg

    @override
    async def run(
        self, instruction: str, environment: BaseEnvironment, context: AgentContext
    ) -> None:
        agent_sessions_dir = (EnvironmentPaths.agent_dir / "sessions").as_posix()
        remote_codex_home = self._REMOTE_CODEX_HOME.as_posix()
        try:
            await super().run(instruction, environment, context)
        finally:
            try:
                await asyncio.shield(
                    self.exec_as_agent(
                        environment,
                        command=(
                            f"if [ -d {shlex.quote(remote_codex_home)}/sessions ] && "
                            f"[ ! -d {shlex.quote(agent_sessions_dir)} ]; then "
                            f"mkdir -p {shlex.quote(EnvironmentPaths.agent_dir.as_posix())} && "
                            f"cp -R {shlex.quote(remote_codex_home)}/sessions {shlex.quote(agent_sessions_dir)}; "
                            "fi"
                        ),
                    )
                )
            except BaseException:
                pass


