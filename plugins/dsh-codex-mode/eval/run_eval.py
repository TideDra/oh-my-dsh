#!/usr/bin/env python3
"""FrontierHarness 30-Task Controlled Benchmark Runner.

Supports three matched evaluation targets under identical conditions:
  - `codex`       : Reference OpenAI Codex CLI 0.164.0 (`--enable unified_exec`, `reasoning_effort=high`)
  - `dsh-creator` : Baseline DeepSeek Harness Creator (`preset-cordis`) mode (`eval/dsh-creator-headless.patch.yml`)
  - `dsh-codex`   : Candidate DeepSeek Harness Codex mode (`headless.patch.yml`)

Controlled variables across all runs:
  - Dataset     : `eval/datasets/frontier-harness-eval` (pinned v1.1.0, 30 selected tasks)
  - Endpoint    : `http://host.docker.internal:4141/v1` (Responses API)
  - API Key     : `sk-1234`
  - Model       : `gpt-6-luna` (`reasoning_effort = high`)
  - Sandbox     : Disabled inside isolated Docker task container
  - Max Timeout : `min(task.toml agent.timeout_sec, 1800s)` (controlled cap across all harnesses)

Examples:
  # Smoke test 1 task on Reference Codex CLI
  python3 eval/run_eval.py --target codex --tasks hf-model-inference --job-name smoke-codex

  # Run full 30-task Reference Codex CLI benchmark
  python3 eval/run_eval.py --target codex --job-name ref-codex-30 -n 6

  # Run full 30-task Baseline DSH Creator benchmark
  python3 eval/run_eval.py --target dsh-creator --job-name base-dsh-creator-30 -n 6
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
DATASET_PATH = EVAL_DIR / "datasets" / "frontier-harness-eval"
SELECTED_TASKS_JSON = EVAL_DIR / "selected-30-tasks.json"
JOBS_DIR = EVAL_DIR / "results"
CACHE_HOME = EVAL_DIR / ".cache"


def _resolve_codex_vendor() -> Path:
    if os.environ.get("CODEX_VENDOR_DIR"):
        return Path(os.environ["CODEX_VENDOR_DIR"])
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


def build_job_config(
    *,
    target: str,
    job_name: str,
    tasks: list[str],
    n_concurrent: int,
    max_timeout_sec: float,
    jobs_dir: Path,
    model: str = "gpt-6-luna",
    reasoning_effort: str = "high",
    tool_mode: str = "auto",
) -> dict[str, Any]:
    common_env = {
        "OPENAI_API_KEY": "sk-1234",
        "OPENAI_BASE_URL": "http://host.docker.internal:4141/v1",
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
                "source": str(PROJECT_ROOT),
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
        help="Subset of task names (defaults to all 30 tasks in selected-30-tasks.json)",
    )
    parser.add_argument(
        "-n",
        "--n-concurrent",
        type=int,
        default=6,
        help="Concurrent Docker trials",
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
        default="gpt-6-luna",
        help="Model ID on the OpenAI-compatible Responses endpoint (e.g. gpt-6-luna, gpt-6.1-sol)",
    )
    parser.add_argument(
        "--reasoning-effort",
        type=str,
        default="high",
        help="Reasoning effort (e.g. low, medium, high, xhigh, max, ultra)",
    )
    parser.add_argument(
        "--tool-mode",
        type=str,
        default="auto",
        choices=["auto", "direct", "code_mode_only"],
        help="Codex tool exposure mode for dsh-codex (auto | direct | code_mode_only)",
    )
    parser.add_argument(
        "--print-only",
        action="store_true",
        help="Write generated Harbor job config JSON and exit without running",
    )
    args = parser.parse_args()

    tasks = args.tasks if args.tasks else load_selected_tasks()
    args.jobs_dir.mkdir(parents=True, exist_ok=True)
    CACHE_HOME.mkdir(parents=True, exist_ok=True)
    configs_dir = CACHE_HOME / "job-configs"
    configs_dir.mkdir(parents=True, exist_ok=True)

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
    )
    cfg_path = configs_dir / f"{args.job_name}.json"
    cfg_path.write_text(json.dumps(job_cfg, indent=2) + "\n")
    print(f"[run_eval] Wrote Harbor JobConfig -> {cfg_path} ({len(tasks)} tasks)")

    if args.print_only:
        return 0

    bridge_proc: subprocess.Popen[bytes] | None = None
    try:
        with socket.create_connection(("172.17.0.1", 4141), timeout=1.0):
            pass
    except OSError:
        print(
            "[run_eval] 172.17.0.1:4141 not listening; starting docker-proxy-bridge.mjs -> 127.0.0.1:4141",
            flush=True,
        )
        bridge_proc = subprocess.Popen(
            ["node", str(EVAL_DIR / "docker-proxy-bridge.mjs")],
            stdout=subprocess.DEVNULL,
            stderr=subprocess.DEVNULL,
        )
        time.sleep(0.4)

    env = os.environ.copy()
    existing_py = env.get("PYTHONPATH", "")
    env["PYTHONPATH"] = f"{EVAL_DIR}:{existing_py}" if existing_py else str(EVAL_DIR)
    env["XDG_CACHE_HOME"] = str(CACHE_HOME)
    docker_cfg_dir = CACHE_HOME / "docker-config"
    docker_cfg_dir.mkdir(parents=True, exist_ok=True)
    env["DOCKER_CONFIG"] = str(docker_cfg_dir)
    env["OPENAI_API_KEY"] = "sk-1234"
    env["OPENAI_BASE_URL"] = "http://host.docker.internal:4141/v1"

    harbor_bin = shutil.which("harbor") or "harbor"
    cmd = [
        harbor_bin,
        "run",
        "-c",
        str(cfg_path),
        "-y",
    ]
    print(f"[run_eval] Executing: {' '.join(cmd)}", flush=True)
    try:
        proc = subprocess.run(cmd, env=env)
        return proc.returncode
    finally:
        if bridge_proc is not None:
            bridge_proc.terminate()


if __name__ == "__main__":
    sys.exit(main())
