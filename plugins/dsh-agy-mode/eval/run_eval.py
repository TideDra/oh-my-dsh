#!/usr/bin/env python3
"""Run matched AGY trials with separate Docker-only gateways and bounded concurrency.

See eval/README.md for per-job bundle preparation, reference version,
dataset, DSH runtime and instructions for auditing the captures.
"""

from __future__ import annotations

import argparse
from hashlib import sha256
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
DATASET_PATH = Path(os.environ.get("FRONTIER_DATASET_PATH", EVAL_DIR / "datasets" / "frontier-harness-eval"))
BUNDLE = Path(os.environ.get("DSH_EVAL_BUNDLE", PROJECT_ROOT)).resolve()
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
        path = Path(os.environ["DSH_RUNTIME_ROOT"]).resolve()
        if path.name == "node_modules":
            return path.parent
        return path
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
HOST_CODEX_RG = Path(os.environ.get("EVAL_RG_PATH", HOST_CODEX_RG))
HOST_NODE_DIR = _resolve_host_node_dir()
HOST_LIBATOMIC = Path("/lib/x86_64-linux-gnu/libatomic.so.1.2.0")
HOST_DSH_RUNTIME = _resolve_dsh_runtime()
RE_ARTIFACTS_AGY = PROJECT_ROOT / ".re-artifacts" / "agy-cli" / "agy"


def runtime_bundle(target: str) -> Path:
    """Keep benchmark materials, jobs, and unrelated files out of trial containers."""
    root = PROJECT_ROOT if target == "dsh-creator" else BUNDLE
    paths = [Path("eval/local-proxy.patch.yml")]
    if target == "dsh-creator":
        paths.extend(map(Path, ["eval/dsh-creator-headless.patch.yml", "eval/creator-dev-context.mjs"]))
    else:
        paths.extend(map(Path, ["package.json", "headless.patch.yml"]))
        for part in ("src", "builtin"):
            paths += [item.relative_to(root) for item in (root / part).rglob("*") if item.is_file()]
    locations = [(path, root / path) for path in sorted(paths)]
    for _, path in locations:
        if not path.resolve().is_relative_to(root):
            raise ValueError(f"Runtime file outside the bundle: {path.name}")
    content = [(key, path.read_bytes()) for key, path in locations]
    manifest = "".join(f"{sha256(data).hexdigest()}  ./{key}\n" for key, data in content)
    digest = sha256(manifest.encode()).hexdigest()
    folder = CACHE_HOME / "bundles" / digest
    for key, data in content:
        path = folder / key
        path.parent.mkdir(parents=True, exist_ok=True)
        if not path.exists():
            path.write_bytes(data)
        elif path.read_bytes() != data:
            raise ValueError(f"Frozen bundle was modified: {path.name}")
    extras = {item.relative_to(folder) for item in folder.rglob("*") if item.is_file()} - set(paths)
    if extras:
        raise ValueError("Unexpected files in the frozen evaluation bundle")
    print(f"[run_eval] Read-only bundle manifest sha256={digest}")
    return folder


def load_selected_tasks() -> list[str]:
    data = json.loads(SELECTED_TASKS_JSON.read_text())
    return [item["task_name"] for item in data["tasks"]]


def ensure_agy_binary() -> Path:
    """Never substitute an unverified CLI or silently fetch a different release."""
    candidates = [RE_ARTIFACTS_AGY, CACHE_HOME / "bin" / "agy", Path.home() / ".local/bin/agy"]
    if os.environ.get("AGY_BIN"):
        candidates = [Path(os.environ["AGY_BIN"])]
    for path in candidates:
        if path.is_file() and os.access(path, os.X_OK):
            version = subprocess.check_output([path, "--version"], text=True, timeout=10).strip()
            if version != "1.5.30":
                raise ValueError(f"Expected agy 1.5.30, found {version}")
            return path.resolve()
    raise FileNotFoundError("Set AGY_BIN to the verified agy 1.5.30 binary")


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
                    "source": str(runtime_bundle(target)),
                    "target": "/opt/dsh-agy-mode",
                    "read_only": True,
                },
            ]
        )
        dsh_env = {
            "OPENAI_API_KEY": "sk-1234",
            "OPENAI_BASE_URL": f"http://host.docker.internal:{bridge_port}/v1",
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
        default=0,
        help="Per-job Docker gateway port (default: automatic)",
    )
    parser.add_argument(
        "--capture-wire",
        action="store_true",
        help="Record private request traces and completion metadata under <job_dir>/_wire_captures/",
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
    os.umask(0o077)

    if args.n_concurrent < 1 or args.n_concurrent > MAX_ALLOWED_CONCURRENCY:
        parser.error(
            f"--n-concurrent (-n) must be between 1 and {MAX_ALLOWED_CONCURRENCY} (got {args.n_concurrent})"
        )

    tasks = args.tasks if args.tasks else load_selected_tasks()
    host = os.environ.get("BRIDGE_LISTEN_HOST", "172.17.0.1")
    if args.resume and args.bridge_port == 0:
        previous = json.loads((args.jobs_dir / args.job_name / "config.json").read_text())
        from urllib.parse import urlsplit
        trial_env = previous["agents"][0]["env"]
        route = trial_env.get("GOOGLE_GEMINI_BASE_URL") or trial_env["OPENAI_BASE_URL"]
        args.bridge_port = urlsplit(route).port
        if not args.bridge_port:
            parser.error("resume requires the original gateway port")
    if args.bridge_port == 0:
        with socket.socket() as listener:
            listener.bind((host, 0))
            args.bridge_port = listener.getsockname()[1]
    if not DATASET_PATH.is_dir():
        raise FileNotFoundError(f"Set FRONTIER_DATASET_PATH to the dataset, got {DATASET_PATH}")
    if args.target == "dsh-agy" and not (BUNDLE / "src" / "index.js").is_file():
        raise FileNotFoundError(f"Invalid DSH_EVAL_BUNDLE {BUNDLE}")
    if args.target != "agy-native":
        if not any((HOST_DSH_RUNTIME / entry).is_file() for entry in
                   ("lib/bin.js", "node_modules/@deepseek-ai/dsh/lib/bin.js")):
            parser.error("DSH_RUNTIME_ROOT must contain the DSH package or its node_modules")
    args.jobs_dir = args.jobs_dir.resolve()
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

    bridge_env = {
        **os.environ,
        "BRIDGE_MAX_SOCKETS": str(args.n_concurrent),
        "BRIDGE_LISTEN_HOST": host,
        "BRIDGE_LISTEN_PORT": str(args.bridge_port),
    }
    capture_dir = args.jobs_dir.resolve() / args.job_name / "_wire_captures"
    if args.target == "agy-native":
        bridge_cmd = ["node", str(EVAL_DIR / "gemini-bridge-proxy.mjs"), "--host", host,
                      "--port", str(args.bridge_port), "--upstream", "http://127.0.0.1:4141/v1"]
        if args.capture_wire:
            bridge_cmd.extend(["--capture-dir", str(capture_dir)])
    else:
        bridge_cmd = ["node", str(EVAL_DIR / "docker-proxy-bridge.mjs")]
        if args.capture_wire:
            bridge_env["BRIDGE_CAPTURE_DIR"] = str(capture_dir)
    if _tcp_listening(host, args.bridge_port):
        raise RuntimeError(f"Refusing to reuse an existing bridge on {host}:{args.bridge_port}")
    bridge = subprocess.Popen(bridge_cmd, env=bridge_env)
    try:
        for _ in range(50):
            if bridge.poll() is not None:
                raise RuntimeError("Bridge exited during startup")
            if _tcp_listening(host, args.bridge_port, timeout=0.2):
                break
            time.sleep(0.1)
        else:
            raise RuntimeError("Bridge failed to start")

        env = os.environ.copy()
        existing_py = env.get("PYTHONPATH", "")
        env["PYTHONPATH"] = f"{EVAL_DIR}:{existing_py}" if existing_py else str(EVAL_DIR)
        env["XDG_CACHE_HOME"] = str(CACHE_HOME)
        docker_cfg_dir = CACHE_HOME / "docker-config"
        docker_cfg_dir.mkdir(parents=True, exist_ok=True)
        env["DOCKER_CONFIG"] = str(docker_cfg_dir)
        env["OPENAI_API_KEY"] = "sk-1234"
        env["OPENAI_BASE_URL"] = f"http://host.docker.internal:{args.bridge_port}/v1"
        env["AGY_BRIDGE_STATS_URL"] = f"http://{host}:{args.bridge_port}/__bridge_stats"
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
                    env["AGY_BRIDGE_STATS_URL"], timeout=2.0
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
        bridge.terminate()
        try:
            bridge.wait(5)
        except subprocess.TimeoutExpired:
            bridge.kill()
            bridge.wait()


if __name__ == "__main__":
    sys.exit(main())
