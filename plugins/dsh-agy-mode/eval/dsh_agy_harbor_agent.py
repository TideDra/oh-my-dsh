"""Harbor 0.22.0 controlled evaluation adapters for the `dsh-agy-mode` benchmark suite:

1. `AgyNativeAgent` (`agy-native`):
   - Reference official closed-source Google Antigravity CLI (`agy 1.5.30`), mounted read-only
     into `/opt/agy/agy` (zero per-trial external downloads).
   - Connects via `GOOGLE_GEMINI_BASE_URL` to `eval/gemini-bridge-proxy.mjs`
     (`http://host.docker.internal:4142/trial/<trial_id>`) -> `http://127.0.0.1:4141/v1` (`gemini-4-hydrogen`).
   - Supports `--effort xhigh` (including `low|medium|high|xhigh|max` added in `agy 1.5.x`),
     timeout-safe `asyncio.shield` collection of `transcript_full.jsonl` + `conversations/*.db`,
     and **full token extraction** from `agy 1.5.x` `PLANNER_RESPONSE` step records (`input_tokens`,
     `cache_read_tokens`, `output_tokens`), with automatic fallback to the bridge's `/__bridge_stats?trial=<id>`
     if a hard container timeout killed `agy` mid-step before flushing `transcript_full.jsonl`!

2. `DshCreatorAgent` (`dsh-creator`):
   - Baseline DeepSeek Harness Creator (`preset-cordis`) mode (`eval/dsh-creator-headless.patch.yml`).
   - Connects directly to `http://host.docker.internal:4141/v1` (`/chat/completions` SSE) with `gemini-4-hydrogen`.

3. `DshAgyAgent` (`dsh-agy`):
   - Candidate `@local/dsh-agy-mode` (`headless.patch.yml`).
   - Connects directly to `http://host.docker.internal:4141/v1` (`/chat/completions` SSE) with `gemini-4-hydrogen`.
"""

from __future__ import annotations

import asyncio
import os
import json
import shlex
import urllib.request
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, override

from harbor.agents.installed.antigravity_cli import AntigravityCli as _HarborAntigravityCli
from harbor.agents.installed.base import BaseInstalledAgent, with_prompt_template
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

_AGY_REASONING_EFFORT_CHOICES = frozenset(
    ("minimal", "low", "medium", "high", "xhigh", "max")
)
_INTERNAL_TRANSCRIPT_TYPES = frozenset(
    ("CHECKPOINT", "CONVERSATION_HISTORY", "EPHEMERAL_MESSAGE")
)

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


class AgyNativeAgent(_HarborAntigravityCli):
    """Reference: Official closed-source Google Antigravity CLI (`agy 1.5.30`).

    Enhancements over stock Harbor `AntigravityCli` (which targeted `agy 1.1.14`):
    1. Uses pre-fetched host binary bind-mounted at `/opt/agy/agy` (or `/opt/agy/agy-musl` fallback
       for musl containers), linking `$HOME/.local/bin/agy` in `install()` with zero network downloads.
    2. Accepts `agy 1.5.x` reasoning efforts (`low`, `medium`, `high`, `xhigh`, `max`) for `gemini-4-hydrogen`.
    3. Routes `GOOGLE_GEMINI_BASE_URL` with per-trial path isolation (`/trial/<trial_id>`) so the host
       `gemini-bridge-proxy.mjs` records exact per-trial request/token telemetry.
    4. Wraps post-run artifact collection in `asyncio.shield(...)` so Harbor timeouts preserve
       `transcript_full.jsonl` and `antigravity-conversation.db`.
    5. Parses `input_tokens`, `cache_read_tokens`, and `output_tokens` directly from `agy 1.5.30`
       `PLANNER_RESPONSE` step records (and falls back to `/__bridge_stats?trial=<id>` if `agy` was
       killed mid-turn before writing step records).
    """

    _HOST_BRIDGE_STATS_URL = os.environ.get("AGY_BRIDGE_STATS_URL", "http://127.0.0.1:4142/__bridge_stats")

    @staticmethod
    @override
    def name() -> str:
        return "agy-native"

    @staticmethod
    @override
    def _validate_reasoning_effort(
        reasoning_effort: Any,
        model_name: str | None,
    ) -> None:
        if (
            reasoning_effort is not None
            and reasoning_effort not in _AGY_REASONING_EFFORT_CHOICES
        ):
            raise ValueError(
                f"Invalid reasoning_effort={reasoning_effort!r}. "
                f"Valid choices: {sorted(_AGY_REASONING_EFFORT_CHOICES)}"
            )

    @staticmethod
    @override
    def _model_is_known(model: str, known: set[str]) -> bool:
        if model in known:
            return True
        return any(
            f"{model}-{effort}" in known for effort in _AGY_REASONING_EFFORT_CHOICES
        )

    def _trial_id(self) -> str:
        # `self.logs_dir` is `<job_dir>/<trial_name>/agent`
        return self.logs_dir.parent.name

    @override
    async def install(self, environment: BaseEnvironment) -> None:
        res = await self.exec_as_agent(
            environment,
            command=(
                "set -euo pipefail; "
                "mkdir -p \"$HOME/.local/bin\"; "
                "if [ -x /opt/agy/agy ] && /opt/agy/agy --version >/dev/null 2>&1; then "
                "  ln -sf /opt/agy/agy \"$HOME/.local/bin/agy\"; "
                "else echo 'Missing pinned Antigravity CLI' >&2; exit 1; "
                "fi; "
                "\"$HOME/.local/bin/agy\" --version"
            ),
        )
        if res.return_code != 0:
            raise RuntimeError(
                f"Failed to install/verify agy binary (rc={res.return_code}): {res.stderr or res.stdout}"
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
        if not self.model_name or "/" not in self.model_name:
            model = self.model_name or "gemini-4-hydrogen"
        else:
            model = self.model_name.split("/")[-1]

        trial_id = self._trial_id()
        raw_base_url = (
            self._get_env("GOOGLE_GEMINI_BASE_URL")
            or "http://host.docker.internal:4142"
        ).rstrip("/")
        self._validate_base_url(raw_base_url)

        real_key = self._resolve_api_key()
        # Note: Trial overlays `self._extra_env` ON TOP of `env` inside `environment.exec()`!
        # Update `GEMINI_API_KEY` in `self._extra_env` too so `x-goog-api-key` carries `trial=<id>__<key>`
        # (since `google-genai-sdk` in `agy` strips path prefixes on `GOOGLE_GEMINI_BASE_URL`!).
        tagged_key = f"trial={trial_id}__{real_key}"
        if "GEMINI_API_KEY" in self._extra_env:
            self._extra_env["GEMINI_API_KEY"] = tagged_key

        env = {
            "GEMINI_CLI_TRUST_WORKSPACE": "true",
            "GEMINI_API_KEY": tagged_key,
            "GOOGLE_GEMINI_BASE_URL": raw_base_url,
        }

        skills_command = self._build_register_skills_command()
        if skills_command:
            await self.exec_as_agent(environment, command=skills_command)

        # Write initial settings.json without customModels registration:
        # `gemini-4-hydrogen` is built into `agy 1.5.30`'s catalog (`gemini-4-hydrogen-xhigh`, etc.)
        # and MUST use its native request path rather than customModels!
        await self.exec_as_agent(
            environment,
            command=self._build_settings_command(model, register_model=False),
        )

        register_model = False
        if model:
            register_model = True
            try:
                listing = await self.exec_as_agent(
                    environment, command="$HOME/.local/bin/agy models", env=env
                )
                known = self._parse_known_models(listing.stdout or "")
                if known:
                    register_model = not self._model_is_known(model, known)
            except Exception:
                self.logger.debug("agy models listing failed; registering model")

        if register_model:
            await self.exec_as_agent(
                environment,
                command=self._build_settings_command(model, register_model=True),
            )

        cli_flags = self.build_cli_flags()
        extra_flags = (cli_flags + " ") if cli_flags else ""
        model_flag = f"--model {shlex.quote(model)} " if model else ""
        effort_flag = (
            f"--effort {shlex.quote(self._reasoning_effort)} "
            if self._reasoning_effort
            else ""
        )

        marker_created = False
        try:
            await self.exec_as_agent(environment, command=f"touch {self._RUN_MARKER}")
            marker_created = True
        except Exception:
            self.logger.debug("run marker creation failed; collecting unscoped")

        try:
            await self.exec_as_agent(
                environment,
                command=(
                    f"mkdir -p /logs/agent; "
                    f"export GEMINI_API_KEY={shlex.quote(tagged_key)}; "
                    f"$HOME/.local/bin/agy --dangerously-skip-permissions "
                    f"--print-timeout {self._PRINT_TIMEOUT} "
                    f'--add-dir "$PWD" '
                    f"{model_flag}{effort_flag}{extra_flags}--prompt={escaped_instruction} "
                    f"2>&1 </dev/null | stdbuf -oL tee /logs/agent/antigravity-cli.txt"
                ),
                env=env,
            )
        finally:
            try:
                await asyncio.shield(
                    self.exec_as_agent(
                        environment,
                        command=self._build_collect_trajectory_command(
                            scoped=marker_created
                        ),
                    )
                )
            except BaseException:
                self.logger.debug(
                    "Best-effort Antigravity trajectory collection failed",
                    exc_info=True,
                )

    def _fetch_bridge_trial_stats(self, trial_id: str) -> dict[str, Any] | None:
        url = f"{self._HOST_BRIDGE_STATS_URL}?trial={trial_id}"
        try:
            with urllib.request.urlopen(url, timeout=2.0) as resp:
                data = json.loads(resp.read().decode("utf-8"))
                if isinstance(data, dict) and int(data.get("requests") or 0) > 0:
                    return data
        except Exception:
            pass
        return None

    def _convert_step_transcript_with_tokens(
        self, records: list[dict[str, Any]]
    ) -> tuple[Trajectory | None, int, int, int, int]:
        """Convert `agy 1.5.x` step transcript records to ATIF v1.7 WITH exact token metrics."""
        steps: list[Step] = []
        pending_calls: list[tuple[Step, str]] = []

        total_prompt_tokens = 0
        total_cached_tokens = 0
        total_output_tokens = 0
        api_calls = 0

        for record in records:
            record_type = str(record.get("type") or "").upper()
            if record_type in _INTERNAL_TRANSCRIPT_TYPES:
                continue

            timestamp = self._transcript_timestamp(record.get("created_at"))
            content = self._transcript_text(record.get("content"))

            if record_type == "USER_INPUT":
                steps.append(
                    Step(
                        step_id=len(steps) + 1,
                        timestamp=timestamp,
                        source="user",
                        message=content,
                    )
                )
                continue

            if record_type == "PLANNER_RESPONSE":
                tool_calls: list[ToolCall] = []
                step_index = record.get("step_index")
                for call_index, raw_call in enumerate(record.get("tool_calls") or []):
                    if not isinstance(raw_call, dict):
                        continue
                    call_id = f"antigravity-{step_index}-{call_index}"
                    raw_arguments = raw_call.get("args")
                    arguments = (
                        raw_arguments
                        if isinstance(raw_arguments, dict)
                        else {"value": raw_arguments}
                    )
                    tool_calls.append(
                        ToolCall(
                            tool_call_id=call_id,
                            function_name=str(raw_call.get("name") or "unknown"),
                            arguments=arguments,
                        )
                    )

                # In `agy 1.5.30`:
                # - `input_tokens` is uncached fresh prompt tokens (`promptTokenCount - cachedContentTokenCount`)
                # - `cache_read_tokens` is `cachedContentTokenCount`
                # - `output_tokens` is `candidatesTokenCount + thoughtsTokenCount`
                fresh_in = int(record.get("input_tokens") or 0)
                cache_read = int(record.get("cache_read_tokens") or 0)
                out_tok = int(record.get("output_tokens") or 0)
                prompt_tok = fresh_in + cache_read

                step_metrics = None
                if prompt_tok > 0 or out_tok > 0:
                    api_calls += 1
                    total_prompt_tokens += prompt_tok
                    total_cached_tokens += cache_read
                    total_output_tokens += out_tok
                    step_metrics = Metrics(
                        prompt_tokens=prompt_tok,
                        completion_tokens=out_tok,
                        cached_tokens=cache_read,
                    )

                reasoning_txt = self._transcript_text(record.get("thinking")) or None
                step = Step(
                    step_id=len(steps) + 1,
                    timestamp=timestamp,
                    source="agent",
                    model_name=str(record.get("model") or self.model_name or "gemini-4-hydrogen"),
                    reasoning_effort=self._reasoning_effort,
                    message=content,
                    reasoning_content=reasoning_txt,
                    tool_calls=tool_calls or None,
                    metrics=step_metrics,
                    llm_call_count=1 if (prompt_tok or out_tok or reasoning_txt or tool_calls or content) else None,
                )
                steps.append(step)
                pending_calls = [(step, call.tool_call_id) for call in tool_calls]
                continue

            error = self._transcript_text(record.get("error"))
            status = str(record.get("status") or "").upper()
            if pending_calls:
                step, call_id = pending_calls.pop(0)
                result_extra = {
                    key: record[key]
                    for key in ("type", "status", "exit_code", "exitCode", "error")
                    if record.get(key) is not None
                }
                result = ObservationResult(
                    source_call_id=call_id,
                    content=content or error or None,
                    extra=result_extra or None,
                )
                if step.observation is None:
                    step.observation = Observation(results=[result])
                else:
                    step.observation.results.append(result)
                continue

            if content or error or status in {"ERROR", "FAILED"}:
                steps.append(
                    Step(
                        step_id=len(steps) + 1,
                        timestamp=timestamp,
                        source="system",
                        message=content or error or f"{record_type} failed",
                        extra={
                            "antigravity_type": record_type,
                            "status": record.get("status"),
                        },
                    )
                )

        if not steps:
            return None, 0, 0, 0, 0

        traj = Trajectory(
            schema_version="ATIF-v1.7",
            session_id=self.session_id,
            agent=Agent(
                name=self.name(),
                version=self.version() or "1.5.30",
                model_name=(self.model_name or "gemini-4-hydrogen").split("/")[-1],
            ),
            steps=steps,
            final_metrics=FinalMetrics(
                total_prompt_tokens=total_prompt_tokens or None,
                total_completion_tokens=total_output_tokens or None,
                total_cached_tokens=total_cached_tokens or None,
                total_steps=len(steps),
                extra={"api_calls": api_calls},
            ),
        )
        return traj, total_prompt_tokens, total_cached_tokens, total_output_tokens, api_calls

    @override
    def populate_context_post_run(self, context: AgentContext) -> None:
        trial_id = self._trial_id()
        bridge_stats = self._fetch_bridge_trial_stats(trial_id)
        if bridge_stats is not None:
            (self.logs_dir / "bridge-usage.json").write_text(
                json.dumps(bridge_stats, indent=2) + "\n"
            )

        gemini_path: Path | None = None
        for candidate in (
            "antigravity-cli.trajectory.jsonl",
            "antigravity-cli.trajectory.json",
        ):
            p = self.logs_dir / candidate
            if p.exists():
                gemini_path = p
                break

        if gemini_path is not None:
            step_records = self._load_step_transcript(gemini_path)
            if step_records is not None:
                traj, p_tok, c_tok, o_tok, _ = self._convert_step_transcript_with_tokens(
                    step_records
                )
                # Reconcile with bridge stats if bridge recorded strictly more tokens (e.g. subagents or mid-turn kill)
                if bridge_stats is not None:
                    bp = int(bridge_stats.get("prompt_tokens") or 0)
                    bc = int(bridge_stats.get("cached_tokens") or 0)
                    bo = int(bridge_stats.get("output_tokens") or 0)
                    if bp > p_tok:
                        p_tok, c_tok, o_tok = bp, bc, bo
                        if traj and traj.final_metrics:
                            traj.final_metrics.total_prompt_tokens = bp
                            traj.final_metrics.total_cached_tokens = bc
                            traj.final_metrics.total_completion_tokens = bo

                context.n_input_tokens = p_tok
                context.n_cache_tokens = c_tok
                context.n_output_tokens = o_tok

                if traj is not None:
                    (self.logs_dir / "trajectory.json").write_text(
                        format_trajectory_json(traj.to_json_dict())
                    )
                return

        # Fallback: if transcript wasn't flushed on hard timeout, still populate bridge token counts!
        super().populate_context_post_run(context)
        if (not context.n_input_tokens) and bridge_stats is not None:
            context.n_input_tokens = int(bridge_stats.get("prompt_tokens") or 0)
            context.n_cache_tokens = int(bridge_stats.get("cached_tokens") or 0)
            context.n_output_tokens = int(bridge_stats.get("output_tokens") or 0)


class _BaseDshHarborAgent(BaseInstalledAgent):
    SUPPORTS_ATIF: bool = True
    MODEL_CONNECTION = ModelConnectionSpec(default_provider="openai")

    _PATCH_PATH: str = "/opt/dsh-agy-mode/headless.patch.yml"
    _PROXY_PATCH_PATH: str = "/opt/dsh-agy-mode/eval/local-proxy.patch.yml"
    _AGENT_NAME: str = "dsh"
    _DEFAULT_VERSION: str = "0.2.3-alpha.4"

    def __init__(
        self,
        *args: Any,
        patch_path: str | None = None,
        reasoning_effort: str = "xhigh",
        **kwargs: Any,
    ) -> None:
        super().__init__(*args, **kwargs)
        self._patch_path = patch_path or self._PATCH_PATH
        self._reasoning_effort = reasoning_effort

    @override
    def get_version_command(self) -> str | None:
        return (
            "LD_LIBRARY_PATH=/opt/host-libs:${LD_LIBRARY_PATH:-} "
            "PATH=/opt/node/bin:$PATH "
            "node /opt/dsh-runtime/lib/bin.js --version"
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
        model_id = (self.model_name or "gemini-4-hydrogen").split("/")[-1]
        access = self.model_connection

        agent_dir = EnvironmentPaths.agent_dir.as_posix()
        remote_dsh_home = f"{agent_dir}/dsh-home"

        env: dict[str, str] = {
            "DSH_HOME": remote_dsh_home,
            "DSH_RUNTIME_ROOT": "/opt/dsh-runtime",
            "DSH_TELEMETRY_DISABLED": "1",
            "DSH_EVAL_MODEL": model_id,
            "DSH_REASONING_EFFORT": self._reasoning_effort,
            "OPENAI_API_KEY": access.api_key or self._get_env("OPENAI_API_KEY") or "sk-1234",
            "OPENAI_BASE_URL": (
                access.configured_base_url
                or self._get_env("OPENAI_BASE_URL")
                or "http://host.docker.internal:4141/v1"
            ),
        }

        trial = self.logs_dir.parent.name
        # Harbor owns OPENAI_BASE_URL. Keep the per-trial prefix on an
        # independent variable to survive model-connection overlays.
        base = env["OPENAI_BASE_URL"].rstrip("/").removesuffix("/v1")
        env["DSH_TRIAL_BASE_URL"] = f"{base}/trial/{trial}/v1"
        export_script_quoted = shlex.quote(_DECOMPRESS_JS)

        try:
            await self.exec_as_agent(
                environment,
                command=(
                    "export LD_LIBRARY_PATH=/opt/host-libs:${LD_LIBRARY_PATH:-}; "
                    "export PATH=/opt/node/bin:$PATH; "
                    f"mkdir -p {shlex.quote(agent_dir)} {shlex.quote(remote_dsh_home)}; "
                    f"printf %s {escaped_instruction} > /tmp/dsh-instruction.txt; "
                    "node /opt/dsh-runtime/lib/bin.js "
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
                ts = _iso_from_ms(ev.get("ts") or ev.get("timestamp") or ev.get("time"))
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
                                raw_args = blk.get("arguments")
                                if isinstance(raw_args, str):
                                    try:
                                        parsed_args = json.loads(raw_args)
                                        targs = parsed_args if isinstance(parsed_args, dict) else {"raw": parsed_args}
                                    except Exception:
                                        targs = {"raw": raw_args}
                                elif isinstance(raw_args, dict):
                                    targs = raw_args
                                else:
                                    targs = {"raw": raw_args}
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
                            model_name=(self.model_name or "gemini-4-hydrogen").split("/")[-1],
                            reasoning_effort=self._reasoning_effort,
                            message=txt,
                            reasoning_content=reasoning,
                            tool_calls=tool_calls or None,
                            observation=(
                                Observation(results=obs_results) if obs_results else None
                            ),
                            metrics=step_metrics,
                            llm_call_count=1 if (prompt_tok or out_tok or reasoning or tool_calls or txt) else None,
                        )
                    )
                    step_idx += 1

        elif stream_file.exists():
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

        # Aggregate subagent sessions if spawned
        subagent_sessions_count = 0
        subagent_api_calls = 0
        subagent_fresh_input = 0
        subagent_cached_input = 0
        subagent_output = 0
        all_sessions_dir = self.logs_dir / "dsh-all-sessions"
        if all_sessions_dir.exists():
            for child_log in sorted(all_sessions_dir.glob("*.jsonl")):
                lines = [
                    ln.strip()
                    for ln in child_log.read_text(errors="replace").splitlines()
                    if ln.strip()
                ]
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
                total_prompt_tokens=(
                    total_prompt + subagent_fresh_input + subagent_cached_input
                )
                or None,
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
                    model_name=(self.model_name or "gemini-4-hydrogen").split("/")[-1],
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

    _PATCH_PATH = "/opt/dsh-agy-mode/eval/dsh-creator-headless.patch.yml"
    _AGENT_NAME = "dsh-creator"

    @staticmethod
    @override
    def name() -> str:
        return "dsh-creator"


class DshAgyAgent(_BaseDshHarborAgent):
    """Candidate: DeepSeek Harness 1:1 Antigravity replica (`@local/dsh-agy-mode`)."""

    _PATCH_PATH = "/opt/dsh-agy-mode/headless.patch.yml"
    _AGENT_NAME = "dsh-agy"

    @staticmethod
    @override
    def name() -> str:
        return "dsh-agy"
