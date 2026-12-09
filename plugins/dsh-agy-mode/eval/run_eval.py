#!/usr/bin/env python3
"""FrontierHarness 30-Task Controlled Benchmark Runner for `dsh-agy-mode`.

Supports three strictly matched evaluation targets under identical conditions (`<= 6` concurrency):
  - `agy-native`  : Reference official closed-source Google Antigravity CLI (`agy 1.5.9`),
                    routed via `eval/gemini-bridge-proxy.mjs` (`http://host.docker.internal:4142`)
                    to `http://127.0.0.1:4141/v1` (`gemini-4-hydrogen`, `--effort xhigh`)
  - `dsh-creator` : Baseline DeepSeek Harness Creator (`preset-cordis`) mode
                    (`eval/dsh-creator-headless.patch.yml`)
  - `dsh-agy`     : Candidate DeepSeek Harness 1:1 Antigravity replica (`headless.patch.yml`)

Controlled variables across all runs:
  - Dataset     : `eval/datasets/frontier-harness-eval` (pinned v1.1.0, 30 selected high-discrimination Linux tasks)
  - Endpoint    : `http://localhost:4141/v1` (`/chat/completions` SSE, API Key `sk-1234`)
  - Model       : `gemini-4-hydrogen` (`reasoning_effort = xhigh`)
  - Concurrency : `n_concurrent <= 6` (enforced strictly)
  - Sandbox     : Disabled inside isolated per-trial Docker container
  - Max Timeout : `min(task.toml agent.timeout_sec, 1800s)`

Examples:
  # 1. Run Reference (Native Google Antigravity CLI `agy`) on all 30 tasks
  python3 eval/run_eval.py --target agy-native --job-name ref-agy-hydrogen-30 -n 6

  # 2. Run Baseline (DSH Creator `preset-cordis`) on all 30 tasks
  python3 eval/run_eval.py --target dsh-creator --job-name base-dsh-creator-hydrogen-30 -n 6

  # 3. Run Candidate (`@local/dsh-agy-mode`) on all 30 tasks
  python3 eval/run_eval.py --target dsh-agy --job-name cand-dsh-agy-v1-hydrogen-30 -n 6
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
import urllib.request
from pathlib import Path
from typing import Any

EVAL_DIR = Path(__file__).resolve().parent
PROJECT_ROOT = EVAL_DIR.parent
DATASET_PATH = EVAL_DIR / "datasets" / "frontier-harness-eval"
SELECTED_TASKS_JSON = EVAL_DIR / "selected-30-tasks.json"
JOBS_DIR = EVAL_DIR / "results"
CACHE_HOME = EVAL_DIR / ".cache"

MAX_ALLOWED_CONCURRENCY = 6
GEMINI_BRIDGE_PORT = 4142

def _resolve_host_node_dir() -> Path:
    if os.environ.get("HOST_NODE_DIR"):
        return Path(os.environ["HOST_NODE_DIR"])
    node_bin = shutil.which("node")
    if node_bin:
        return Path(node_bin).resolve().parent.parent
    return Path.home() / ".local" / "opt" / "node-v26.13.1-linux-x64"


def _resolve_dsh_runtime() -> Path:
    if os.environ.get("DSH_RUNTIME_ROOT"):
        return Path(os.environ["DSH_RUNTIME_ROOT"])
    dsh_bin = shutil.which("dsh")
    if dsh_bin:
        cur = Path(dsh_bin).resolve().parent
        for _ in range(6):
            if (cur / "node_modules" / "@deepseek-ai" / "dsh").exists():
                return cur
            if (cur / "package.json").exists() and cur.name == "dsh":
                return cur
            cur = cur.parent
    npx_root = Path.home() / ".npm" / "_npx"
    if npx_root.exists():
        for entry in sorted(npx_root.iterdir()):
            if (entry / "node_modules" / "@deepseek-ai" / "dsh").exists():
                return entry
    return Path("/usr/local/lib/node_modules/@deepseek-ai/dsh")


HOST_CODEX_RG = (
    Path.home()
    / ".local/lib/node_modules/@openai/codex/node_modules/"
    "@openai/codex-linux-x64/vendor/x86_64-unknown-linux-musl/codex-path/rg"
)
HOST_NODE_DIR = _resolve_host_node_dir()
HOST_LIBATOMIC = Path("/lib/x86_64-linux-gnu/libatomic.so.1.2.0")
HOST_DSH_RUNTIME = _resolve_dsh_runtime()
RE_ARTIFACTS_AGY = PROJECT_ROOT / ".re-artifacts" / "agy-cli" / "agy"


def load_selected_tasks() -> list[str]:
    data = json.loads(SELECTED_TASKS_JSON.read_text())
    return [item["task_name"] for item in data["tasks"]]


def ensure_agy_binary() -> Path:
    """Locate pre-fetched `agy` binary (zero duplicate downloads when `.re-artifacts/agy-cli/agy` exists)."""
    candidates = [
        RE_ARTIFACTS_AGY,
        CACHE_HOME / "bin" / "agy",
        Path.home() / ".local" / "bin" / "agy",
    ]
    for cand in candidates:
        if cand.exists() and os.access(cand, os.X_OK):
            return cand

    bin_dir = CACHE_HOME / "bin"
    bin_dir.mkdir(parents=True, exist_ok=True)
    print(f"[run_eval] Downloading official agy binary into {bin_dir} ...", flush=True)
    subprocess.run(
        [
            "bash",
            "-c",
            f"curl -fsSL https://antigravity.google/cli/install.sh | bash -s -- --dir {bin_dir}",
        ],
        check=True,
    )
    target = bin_dir / "agy"
    if not target.exists():
        raise FileNotFoundError(f"Expected agy binary at {target}")
    return target


def build_job_config(
    *,
    target: str,
    job_name: str,
    tasks: list[str],
    n_concurrent: int,
    max_timeout_sec: float,
    jobs_dir: Path,
    model: str = "gemini-4-hydrogen",
    reasoning_effort: str = "xhigh",
    bridge_port: int = GEMINI_BRIDGE_PORT,
) -> dict[str, Any]:
    if n_concurrent < 1 or n_concurrent > MAX_ALLOWED_CONCURRENCY:
        raise ValueError(
            f"n_concurrent must be between 1 and {MAX_ALLOWED_CONCURRENCY} (got {n_concurrent})"
        )

    mounts: list[dict[str, Any]] = []
    if HOST_CODEX_RG.exists():
        mounts.append(
            {
                "type": "bind",
                "source": str(HOST_CODEX_RG),
                "target": "/usr/local/bin/rg",
                "read_only": True,
            }
        )

    if target == "agy-native":
        agy_bin = ensure_agy_binary()
        mounts.append(
            {
                "type": "bind",
                "source": str(agy_bin),
                "target": "/opt/agy/agy",
                "read_only": True,
            }
        )
        agy_env = {
            "GEMINI_API_KEY": "sk-1234",
            "GOOGLE_GEMINI_BASE_URL": f"http://host.docker.internal:{bridge_port}",
            "HARBOR_ALLOW_INSECURE_MODEL_BASE_URL": "true",
        }
        agent_cfg: dict[str, Any] = {
            "import_path": "dsh_agy_harbor_agent:AgyNativeAgent",
            "model_name": f"google/{model}",
            "max_timeout_sec": max_timeout_sec,
            "env": agy_env,
            "kwargs": {
                "reasoning_effort": reasoning_effort,
            },
        }
    elif target in ("dsh-creator", "dsh-agy"):
        if target == "dsh-agy" and not (PROJECT_ROOT / "headless.patch.yml").exists():
            print(
                "[run_eval] Note: headless.patch.yml is not yet created (pending Task t3 @local/dsh-agy-mode).",
                file=sys.stderr,
            )
        import_cls = (
            "dsh_agy_harbor_agent:DshCreatorAgent"
            if target == "dsh-creator"
            else "dsh_agy_harbor_agent:DshAgyAgent"
        )
        mounts.extend(
            [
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
                    "target": "/opt/dsh-agy-mode",
                    "read_only": True,
                },
            ]
        )
        dsh_env = {
            "OPENAI_API_KEY": "sk-1234",
            "OPENAI_BASE_URL": "http://host.docker.internal:4141/v1",
        }
        agent_cfg = {
            "import_path": import_cls,
            "model_name": f"openai/{model}",
            "max_timeout_sec": max_timeout_sec,
            "env": dsh_env,
            "kwargs": {
                "reasoning_effort": reasoning_effort,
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
                "path": str(DATASET_PATH.resolve()),
                "task_names": tasks,
            }
        ],
    }


def _tcp_listening(host: str, port: int, timeout: float = 0.8) -> bool:
    try:
        with socket.create_connection((host, port), timeout=timeout):
            return True
    except OSError:
        return False


def main() -> int:
    parser = argparse.ArgumentParser(
        description="Run FrontierHarness controlled eval for agy-native, dsh-creator, and dsh-agy"
    )
    parser.add_argument(
        "--target",
        required=True,
        choices=["agy-native", "dsh-creator", "dsh-agy"],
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
        help=f"Concurrent Docker trials (strictly <= {MAX_ALLOWED_CONCURRENCY}, default: 6)",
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
        default="gemini-4-hydrogen",
        help="Target model ID on localhost:4141/v1 (default: gemini-4-hydrogen)",
    )
    parser.add_argument(
        "--reasoning-effort",
        type=str,
        default="xhigh",
        help="Reasoning effort (low, medium, high, xhigh; default: xhigh)",
    )
    parser.add_argument(
        "--bridge-port",
        type=int,
        default=GEMINI_BRIDGE_PORT,
        help="Host port for eval/gemini-bridge-proxy.mjs when target=agy-native (default: 4142)",
    )
    parser.add_argument(
        "--capture-wire",
        action="store_true",
        help="Record full Gemini <-> OpenAI wire JSONL payloads under <job_dir>/_wire_captures/",
    )
    parser.add_argument(
        "--resume",
        action="store_true",
        help="Resume an existing job directory via `harbor job resume` instead of `harbor run`",
    )
    parser.add_argument(
        "--filter-error-type",
        action="append",
        default=[],
        help="When --resume is passed, remove trials with these exception_type values before resuming (repeatable)",
    )
    parser.add_argument(
        "--print-only",
        action="store_true",
        help="Write generated Harbor job config JSON and exit without running",
    )
    args = parser.parse_args()

    if args.n_concurrent < 1 or args.n_concurrent > MAX_ALLOWED_CONCURRENCY:
        parser.error(
            f"--n-concurrent (-n) must be between 1 and {MAX_ALLOWED_CONCURRENCY} (got {args.n_concurrent})"
        )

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
        bridge_port=args.bridge_port,
    )
    cfg_path = configs_dir / f"{args.job_name}.json"
    cfg_path.write_text(json.dumps(job_cfg, indent=2) + "\n")
    print(
        f"[run_eval] Wrote Harbor JobConfig -> {cfg_path} (target={args.target}, model={args.model}, effort={args.reasoning_effort}, n={args.n_concurrent}, tasks={len(tasks)})"
    )

    if args.print_only:
        return 0

    if args.target == "dsh-agy" and not (PROJECT_ROOT / "headless.patch.yml").exists():
        raise FileNotFoundError(
            f"Cannot execute --target dsh-agy before {PROJECT_ROOT / 'headless.patch.yml'} is implemented in Task t3."
        )

    tcp_bridge_proc: subprocess.Popen[bytes] | None = None
    gemini_bridge_proc: subprocess.Popen[bytes] | None = None

    try:
        if args.target in ("dsh-creator", "dsh-agy"):
            if not _tcp_listening("172.17.0.1", 4141):
                print(
                    "[run_eval] 172.17.0.1:4141 not listening; starting docker-proxy-bridge.mjs -> 127.0.0.1:4141",
                    flush=True,
                )
                tcp_bridge_proc = subprocess.Popen(
                    ["node", str(EVAL_DIR / "docker-proxy-bridge.mjs")],
                    stdout=subprocess.DEVNULL,
                    stderr=subprocess.DEVNULL,
                )
                time.sleep(0.4)

        if args.target == "agy-native":
            if not _tcp_listening("127.0.0.1", args.bridge_port):
                cmd_bridge = [
                    "node",
                    str(EVAL_DIR / "gemini-bridge-proxy.mjs"),
                    "--host",
                    "0.0.0.0",
                    "--port",
                    str(args.bridge_port),
                    "--upstream",
                    "http://127.0.0.1:4141/v1",
                ]
                if args.capture_wire:
                    cap_dir = args.jobs_dir / args.job_name / "_wire_captures"
                    cmd_bridge.extend(["--capture-dir", str(cap_dir)])
                print(
                    f"[run_eval] Starting gemini-bridge-proxy.mjs on 0.0.0.0:{args.bridge_port} -> http://127.0.0.1:4141/v1",
                    flush=True,
                )
                gemini_bridge_proc = subprocess.Popen(
                    cmd_bridge,
                    stdout=subprocess.DEVNULL,
                    stderr=subprocess.DEVNULL,
                )
                for _ in range(25):
                    if _tcp_listening("127.0.0.1", args.bridge_port, timeout=0.2):
                        break
                    time.sleep(0.1)
                else:
                    raise RuntimeError(
                        f"gemini-bridge-proxy.mjs failed to start on port {args.bridge_port}"
                    )

        env = os.environ.copy()
        existing_py = env.get("PYTHONPATH", "")
        env["PYTHONPATH"] = f"{EVAL_DIR}:{existing_py}" if existing_py else str(EVAL_DIR)
        env["XDG_CACHE_HOME"] = str(CACHE_HOME)
        docker_cfg_dir = CACHE_HOME / "docker-config"
        docker_cfg_dir.mkdir(parents=True, exist_ok=True)
        env["DOCKER_CONFIG"] = str(docker_cfg_dir)
        env["OPENAI_API_KEY"] = "sk-1234"
        env["OPENAI_BASE_URL"] = "http://host.docker.internal:4141/v1"
        env["GEMINI_API_KEY"] = "sk-1234"
        env["GOOGLE_GEMINI_BASE_URL"] = f"http://host.docker.internal:{args.bridge_port}"
        env["HARBOR_ALLOW_INSECURE_MODEL_BASE_URL"] = "true"

        harbor_bin = shutil.which("harbor") or str(Path.home() / ".local" / "bin" / "harbor")
        if args.resume:
            job_dir_path = args.jobs_dir / args.job_name
            cmd = [
                harbor_bin,
                "job",
                "resume",
                "-p",
                str(job_dir_path),
            ]
            for ferr in args.filter_error_type:
                cmd.extend(["-f", ferr])
        else:
            cmd = [
                harbor_bin,
                "run",
                "-c",
                str(cfg_path),
                "-y",
            ]
        print(f"[run_eval] Executing: {' '.join(cmd)}", flush=True)
        proc = subprocess.run(cmd, env=env)

        # Persist aggregate bridge stats snapshot for auditability
        if args.target == "agy-native":
            try:
                with urllib.request.urlopen(
                    f"http://127.0.0.1:{args.bridge_port}/__bridge_stats", timeout=2.0
                ) as resp:
                    jdir = args.jobs_dir / args.job_name
                    if jdir.exists():
                        snap_name = (
                            "bridge-stats-resume-summary.json"
                            if args.resume and (jdir / "bridge-stats-summary.json").exists()
                            else "bridge-stats-summary.json"
                        )
                        (jdir / snap_name).write_bytes(resp.read())
            except Exception:
                pass

        return proc.returncode
    finally:
        if gemini_bridge_proc is not None:
            gemini_bridge_proc.terminate()
        if tcp_bridge_proc is not None:
            tcp_bridge_proc.terminate()


if __name__ == "__main__":
    sys.exit(main())
