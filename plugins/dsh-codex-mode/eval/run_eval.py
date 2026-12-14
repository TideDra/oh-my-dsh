#!/usr/bin/env python3
"""FrontierHarness Controlled Benchmark Runner (Codex CLI 0.177.4 vs dsh-codex-mode 0.177.4).

Supports matched evaluation targets under identical conditions:
  - `codex`       : Reference OpenAI Codex CLI 0.177.4 (`--enable unified_exec`, `reasoning_effort=high`)
  - `dsh-creator` : Baseline DeepSeek Harness Creator (`preset-cordis`) mode (`eval/dsh-creator-headless.patch.yml`)
  - `dsh-codex`   : Candidate DeepSeek Harness Codex mode (`headless.patch.yml`)

Controlled variables across all runs:
  - Dataset     : `/home/gongrui/projects/dsh-codex-mode/eval/datasets/frontier-harness-eval` (v1.1.0)
  - Endpoint    : `http://localhost:4141/v1` via per-job HTTP wire-capture bridge (`docker-proxy-bridge.mjs`)
  - API Key     : `sk-1234`
  - Model       : `gpt-6.3-astra` (`reasoning_effort = high`)
  - Sandbox     : Disabled inside isolated Docker task container
  - Max Timeout : `min(task.toml agent.timeout_sec, 1800s)` (controlled cap across all harnesses)

Examples:
  # Smoke test 1 task on Reference Codex CLI 0.177.4
  python3 eval/run_eval.py --target codex --tasks cancel-async-tasks --job-name smoke-codex -n 1

  # Run 10-task side-by-side comparison (3 concurrent each = 6 total against localhost:4141)
  python3 eval/run_eval.py --target codex --tasks-file eval/tasks-10.txt --job-name codex-01774-10 -n 3
  python3 eval/run_eval.py --target dsh-codex --tasks-file eval/tasks-10.txt --job-name dsh-codex-01774-10 -n 3
"""

from __future__ import annotations

import argparse
import json
import os
import shutil
import socket
import subprocess
import sys
import time
from pathlib import Path
from typing import Any

EVAL_DIR = Path(__file__).resolve().parent
PROJECT_ROOT = EVAL_DIR.parent
DEFAULT_DATASET_PATH = Path("/home/gongrui/projects/dsh-codex-mode/eval/datasets/frontier-harness-eval")
DATASET_PATH = Path(os.environ.get("FRONTIER_DATASET_PATH", str(DEFAULT_DATASET_PATH)))
SELECTED_TASKS_JSON = EVAL_DIR / "selected-30-tasks.json"
JOBS_DIR = EVAL_DIR / "results"
CACHE_HOME = EVAL_DIR / ".cache"
ISOLATED_CODEX_01774_DIR = Path("/tmp/codex-cli-01774-bin")


def _resolve_codex_vendor() -> Path:
    if os.environ.get("CODEX_VENDOR_DIR"):
        return Path(os.environ["CODEX_VENDOR_DIR"])
    if (ISOLATED_CODEX_01774_DIR / "bin" / "codex").exists():
        return ISOLATED_CODEX_01774_DIR
    codex_bin = shutil.which("codex")
    if codex_bin:
        real = Path(codex_bin).resolve()
        candidate = (
            real.parent.parent
            / "node_modules/@openai/codex-linux-x64/vendor/x86_64-unknown-linux-musl"
        )
        if candidate.exists():
            return candidate
    return Path.home() / ".local/lib/node_modules/@openai/codex/node_modules/@openai/codex-linux-x64/vendor/x86_64-unknown-linux-musl"


def _resolve_dsh_runtime() -> Path:
    if os.environ.get("DSH_RUNTIME_ROOT"):
        return Path(os.environ["DSH_RUNTIME_ROOT"])
    dsh_bin = shutil.which("dsh")
    if dsh_bin:
        cur = Path(dsh_bin).resolve().parent
        for _ in range(6):
            if (cur / "node_modules/@deepseek-ai/dsh").exists():
                return cur
            cur = cur.parent
    return Path("/opt/dsh-runtime")


def _resolve_node_dir() -> Path:
    if os.environ.get("HOST_NODE_DIR"):
        return Path(os.environ["HOST_NODE_DIR"])
    node_bin = shutil.which("node")
    if node_bin:
        return Path(node_bin).resolve().parent.parent
    return Path("/usr/local")


HOST_CODEX_VENDOR = _resolve_codex_vendor()
HOST_NODE_DIR = _resolve_node_dir()
HOST_LIBATOMIC = Path(os.environ.get("HOST_LIBATOMIC", "/lib/x86_64-linux-gnu/libatomic.so.1.2.0"))
HOST_DSH_RUNTIME = _resolve_dsh_runtime()


def load_selected_tasks() -> list[str]:
    data = json.loads(SELECTED_TASKS_JSON.read_text())
    return [item["task_name"] for item in data["tasks"]]


def load_tasks_file(path: Path) -> list[str]:
    tasks: list[str] = []
    for raw in path.read_text().splitlines():
        line = raw.strip()
        if not line or line.startswith("#"):
            continue
        tasks.append(line)
    return tasks


def _pick_free_port(host: str = "172.17.0.1") -> int:
    with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as s:
        s.bind((host, 0))
        return int(s.getsockname()[1])


def _wait_for_port(host: str, port: int, timeout_sec: float = 5.0) -> None:
    deadline = time.monotonic() + timeout_sec
    while time.monotonic() < deadline:
        try:
            with socket.create_connection((host, port), timeout=0.5):
                return
        except OSError:
            time.sleep(0.1)
    raise RuntimeError(f"Proxy bridge did not start listening on {host}:{port} within {timeout_sec}s")


def build_job_config(
    *,
    target: str,
    job_name: str,
    tasks: list[str],
    n_concurrent: int,
    max_timeout_sec: float,
    jobs_dir: Path,
    model: str = "gpt-6.3-astra",
    reasoning_effort: str = "high",
    tool_mode: str = "auto",
    openai_base_url: str = "http://host.docker.internal:4141/v1",
) -> dict[str, Any]:
    common_env = {
        "OPENAI_API_KEY": "sk-1234",
        "OPENAI_BASE_URL": openai_base_url,
    }

    if target == "codex":
        mounts = [
            {
                "type": "bind",
                "source": str(HOST_CODEX_VENDOR / "bin" / "codex"),
                "target": "/usr/local/bin/codex",
                "read_only": True,
            },
            {
                "type": "bind",
                "source": str(HOST_CODEX_VENDOR / "bin" / "codex-code-mode-host"),
                "target": "/usr/local/bin/codex-code-mode-host",
                "read_only": True,
            },
            {
                "type": "bind",
                "source": str(HOST_CODEX_VENDOR / "codex-path" / "rg"),
                "target": "/usr/local/bin/rg",
                "read_only": True,
            },
        ]
        exec_server = HOST_CODEX_VENDOR / "bin" / "codex-exec-server"
        if exec_server.exists():
            mounts.append(
                {
                    "type": "bind",
                    "source": str(exec_server),
                    "target": "/usr/local/bin/codex-exec-server",
                    "read_only": True,
                }
            )
        agent_cfg: dict[str, Any] = {
            "import_path": "dsh_harbor_agent:CodexReferenceAgent",
            "model_name": f"openai/{model}",
            "max_timeout_sec": max_timeout_sec,
            "env": common_env,
            "kwargs": {
                "config": str(EVAL_DIR / "codex-config.toml"),
                "reasoning_effort": reasoning_effort,
                "web_search": "disabled",
            },
        }
    elif target in ("dsh-creator", "dsh-codex"):
        import_cls = (
            "dsh_harbor_agent:DshCreatorAgent"
            if target == "dsh-creator"
            else "dsh_harbor_agent:DshCodexAgent"
        )
        mounts = [
            {
                "type": "bind",
                "source": str(HOST_NODE_DIR),
                "target": "/opt/node",
                "read_only": True,
            },
            {
                "type": "bind",
                "source": str(HOST_LIBATOMIC),
                "target": "/opt/host-libs/libatomic.so.1",
                "read_only": True,
            },
            {
                "type": "bind",
                "source": str(HOST_DSH_RUNTIME),
                "target": "/opt/dsh-runtime",
                "read_only": True,
            },
            {
                "type": "bind",
                "source": str(Path(os.environ.get("DSH_EVAL_BUNDLE", PROJECT_ROOT)).resolve()),
                "target": "/opt/dsh-codex-mode",
                "read_only": True,
            },
            {
                "type": "bind",
                "source": str(HOST_CODEX_VENDOR / "codex-path" / "rg"),
                "target": "/usr/local/bin/rg",
                "read_only": True,
            },
        ]
        agent_cfg = {
            "import_path": import_cls,
            "model_name": f"openai/{model}",
            "max_timeout_sec": max_timeout_sec,
            "env": common_env,
            "kwargs": {
                "reasoning_effort": reasoning_effort,
                "tool_mode": tool_mode,
            },
        }
    else:
        raise ValueError(f"Unsupported target: {target}")

    return {
        "job_name": job_name,
        "jobs_dir": str(jobs_dir),
        "n_attempts": 1,
        "timeout_multiplier": 1.0,
        "orchestrator": {
            "type": "local",
            "n_concurrent_trials": n_concurrent,
            "quiet": True,
            "retry": {
                "max_retries": 2,
                "include_exceptions": [
                    "ApiRateLimitError",
                    "ApiOverloadedError",
                    "ApiInternalServerError",
                    "ApiConnectionClosedError",
                    "NetworkConnectionError",
                ],
            },
        },
        "environment": {
            "type": "docker",
            "delete": True,
            "mounts": mounts,
            "extra_docker_compose": [str(EVAL_DIR / "harbor-local-proxy.yaml")],
        },
        "verifier": {
            "disable": False,
        },
        "agents": [agent_cfg],
        "datasets": [
            {
                "path": str(DATASET_PATH),
                "task_names": tasks,
            }
        ],
    }


def main() -> int:
    parser = argparse.ArgumentParser(description="Run FrontierHarness controlled eval")
    parser.add_argument(
        "--target",
        required=True,
        choices=["codex", "dsh-creator", "dsh-codex"],
        help="Harness configuration to evaluate",
    )
    parser.add_argument("--job-name", required=True, help="Harbor job directory name")
    parser.add_argument(
        "--tasks",
        nargs="*",
        default=None,
        help="Subset of task names (overrides --tasks-file and selected-30-tasks.json)",
    )
    parser.add_argument(
        "--tasks-file",
        type=Path,
        default=None,
        help="Path to newline-delimited task list file (e.g. eval/tasks-10.txt)",
    )
    parser.add_argument(
        "-n",
        "--n-concurrent",
        type=int,
        default=3,
        help="Concurrent Docker trials (default: 3 so two parallel jobs stay <= 6 total)",
    )
    parser.add_argument(
        "--max-timeout-sec",
        type=float,
        default=1800.0,
        help="Upper bound on per-trial agent execution timeout in seconds (default: 1800)",
    )
    parser.add_argument(
        "--jobs-dir",
        type=Path,
        default=JOBS_DIR,
        help="Output jobs root directory",
    )
    parser.add_argument(
        "--model",
        type=str,
        default="gpt-6.3-astra",
        help="Model ID on the OpenAI-compatible Responses endpoint (default: gpt-6.3-astra)",
    )
    parser.add_argument(
        "--reasoning-effort",
        type=str,
        default="high",
        help="Reasoning effort (e.g. low, medium, high, xhigh, max, ultra, persistent)",
    )
    parser.add_argument(
        "--tool-mode",
        type=str,
        default="auto",
        choices=["auto", "direct", "code_mode_only"],
        help="Codex tool exposure mode for dsh-codex (auto | direct | code_mode_only)",
    )
    parser.add_argument(
        "--bridge-port",
        type=int,
        default=0,
        help="Host docker0 port for per-job wire-capture HTTP proxy (0 = auto free port)",
    )
    parser.add_argument(
        "--no-wire-capture",
        action="store_true",
        help="Disable saving /v1/responses wire captures",
    )
    parser.add_argument(
        "--print-only",
        action="store_true",
        help="Write generated Harbor job config JSON and exit without running",
    )
    args = parser.parse_args()

    if args.tasks:
        tasks = args.tasks
    elif args.tasks_file:
        tasks = load_tasks_file(args.tasks_file)
    else:
        tasks = load_selected_tasks()

    args.jobs_dir.mkdir(parents=True, exist_ok=True)
    CACHE_HOME.mkdir(parents=True, exist_ok=True)
    configs_dir = CACHE_HOME / "job-configs"
    configs_dir.mkdir(parents=True, exist_ok=True)

    bridge_host = os.environ.get("BRIDGE_LISTEN_HOST", "172.17.0.1")
    bridge_port = args.bridge_port if args.bridge_port > 0 else _pick_free_port(bridge_host)
    openai_base_url = f"http://host.docker.internal:{bridge_port}/v1"
    wire_capture_dir = args.jobs_dir / args.job_name / "wire-captures"

    job_cfg = build_job_config(
        target=args.target,
        job_name=args.job_name,
        tasks=tasks,
        n_concurrent=args.n_concurrent,
        max_timeout_sec=args.max_timeout_sec,
        jobs_dir=args.jobs_dir,
        model=args.model,
        reasoning_effort=args.reasoning_effort,
        tool_mode=args.tool_mode,
        openai_base_url=openai_base_url,
    )
    cfg_path = configs_dir / f"{args.job_name}.json"
    cfg_path.write_text(json.dumps(job_cfg, indent=2) + "\n")
    print(f"[run_eval] Wrote Harbor JobConfig -> {cfg_path} ({len(tasks)} tasks)")
    print(f"[run_eval] Dataset: {DATASET_PATH}")
    print(f"[run_eval] Codex vendor: {HOST_CODEX_VENDOR} | DSH worktree: {PROJECT_ROOT}")

    if args.print_only:
        return 0

    bridge_env = os.environ.copy()
    bridge_env["BRIDGE_MAX_SOCKETS"] = str(args.n_concurrent)
    bridge_env["BRIDGE_LISTEN_HOST"] = bridge_host
    bridge_env["BRIDGE_LISTEN_PORT"] = str(bridge_port)
    bridge_env["BRIDGE_TARGET_HOST"] = os.environ.get("BRIDGE_TARGET_HOST", "127.0.0.1")
    bridge_env["BRIDGE_TARGET_PORT"] = os.environ.get("BRIDGE_TARGET_PORT", "4141")
    if not args.no_wire_capture:
        wire_capture_dir.mkdir(parents=True, exist_ok=True)
        bridge_env["BRIDGE_CAPTURE_DIR"] = str(wire_capture_dir)
    else:
        bridge_env.pop("BRIDGE_CAPTURE_DIR", None)

    print(
        f"[run_eval] Starting HTTP wire-capture bridge on {bridge_host}:{bridge_port} -> 127.0.0.1:4141"
        + (f" (captures -> {wire_capture_dir})" if not args.no_wire_capture else ""),
        flush=True,
    )
    bridge_log = CACHE_HOME / f"bridge-{args.job_name}.log"
    bridge_log_fh = open(bridge_log, "wb")
    bridge_proc = subprocess.Popen(
        ["node", str(EVAL_DIR / "docker-proxy-bridge.mjs")],
        env=bridge_env,
        stdout=bridge_log_fh,
        stderr=subprocess.STDOUT,
    )

    env = os.environ.copy()
    existing_py = env.get("PYTHONPATH", "")
    env["PYTHONPATH"] = f"{EVAL_DIR}:{existing_py}" if existing_py else str(EVAL_DIR)
    env["XDG_CACHE_HOME"] = str(CACHE_HOME)
    docker_cfg_dir = CACHE_HOME / "docker-config"
    docker_cfg_dir.mkdir(parents=True, exist_ok=True)
    env["DOCKER_CONFIG"] = str(docker_cfg_dir)
    env["OPENAI_API_KEY"] = "sk-1234"
    env["OPENAI_BASE_URL"] = openai_base_url

    harbor_bin = shutil.which("harbor") or "harbor"
    cmd = [
        harbor_bin,
        "run",
        "-c",
        str(cfg_path),
        "-y",
    ]
    try:
        _wait_for_port(bridge_host, bridge_port, timeout_sec=5.0)
        print(f"[run_eval] Executing: {' '.join(cmd)}", flush=True)
        proc = subprocess.run(cmd, env=env)
        return proc.returncode
    finally:
        bridge_proc.terminate()
        try:
            bridge_proc.wait(timeout=5.0)
        except subprocess.TimeoutExpired:
            bridge_proc.kill()
        bridge_log_fh.close()


if __name__ == "__main__":
    sys.exit(main())
