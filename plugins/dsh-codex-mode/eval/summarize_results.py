#!/usr/bin/env python3
"""Summarize and compare Harbor job results across Reference (Codex CLI),
Baseline (DSH Creator), and Candidate (DSH Codex Mode) on the 30 selected tasks.

Outputs:
  - Structured JSON summary (`--json-out`)
  - Markdown comparison report (`--md-out`)
"""

from __future__ import annotations

import argparse
import json
import statistics
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

EVAL_DIR = Path(__file__).resolve().parent
SELECTED_TASKS_JSON = EVAL_DIR / "selected-30-tasks.json"


def _parse_iso(ts: str | None) -> datetime | None:
    if not ts:
        return None
    try:
        return datetime.fromisoformat(ts.replace("Z", "+00:00"))
    except ValueError:
        return None


def _duration_sec(timing: dict[str, Any] | None) -> float | None:
    if not isinstance(timing, dict):
        return None
    s = _parse_iso(timing.get("started_at"))
    f = _parse_iso(timing.get("finished_at"))
    if s and f:
        return round((f - s).total_seconds(), 2)
    return None


def _count_trajectory_stats(trial_dir: Path) -> dict[str, Any]:
    traj_path = trial_dir / "agent" / "trajectory.json"
    tool_counts: dict[str, int] = {}
    agent_steps = 0
    if traj_path.exists():
        try:
            traj = json.loads(traj_path.read_text())
            for st in traj.get("steps", []):
                if st.get("source") == "agent":
                    agent_steps += 1
                    for tc in st.get("tool_calls") or []:
                        fn = tc.get("function_name") or "unknown"
                        tool_counts[fn] = tool_counts.get(fn, 0) + 1
        except Exception:
            pass
    return {
        "has_trajectory": traj_path.exists(),
        "agent_steps": agent_steps,
        "total_tool_calls": sum(tool_counts.values()),
        "tool_counts": dict(sorted(tool_counts.items(), key=lambda kv: (-kv[1], kv[0]))),
    }


def load_job_trials(job_dir: Path) -> dict[str, dict[str, Any]]:
    by_task: dict[str, dict[str, Any]] = {}
    if not job_dir.exists():
        return by_task

    for result_file in sorted(job_dir.glob("*/result.json")):
        trial_dir = result_file.parent
        try:
            res = json.loads(result_file.read_text())
        except Exception:
            continue
        raw_task_name = res.get("task_name")
        if not raw_task_name:
            continue
        task_name = str(raw_task_name).split("/")[-1]

        ver = res.get("verifier_result") or {}
        rewards = ver.get("rewards") or {}
        reward = float(rewards.get("reward") or 0.0)
        passed = reward >= 1.0

        exc = res.get("exception_info") or {}
        exc_type = exc.get("exception_type")
        is_timeout = exc_type == "AgentTimeoutError"

        ares = res.get("agent_result") or {}
        n_in = int(ares.get("n_input_tokens") or 0)
        n_cache = int(ares.get("n_cache_tokens") or 0)
        n_out = int(ares.get("n_output_tokens") or 0)

        agent_sec = _duration_sec(res.get("agent_execution"))
        ver_sec = _duration_sec(res.get("verifier"))
        traj_stats = _count_trajectory_stats(trial_dir)

        outcome = "pass" if passed else ("timeout" if is_timeout else "fail")
        if exc_type and not passed and not is_timeout and res.get("agent_execution") is None:
            outcome = "infra_error"

        by_task[task_name] = {
            "trial_name": res.get("trial_name") or trial_dir.name,
            "trial_dir": str(trial_dir.relative_to(EVAL_DIR.parent)),
            "reward": reward,
            "passed": passed,
            "outcome": outcome,
            "exception_type": exc_type,
            "exception_message": (exc.get("exception_message") or "")[:300] if exc_type else None,
            "agent_sec": agent_sec,
            "verifier_sec": ver_sec,
            "input_tokens": n_in,
            "cached_tokens": n_cache,
            "output_tokens": n_out,
            "cache_hit_rate": round(n_cache / n_in, 4) if n_in > 0 else None,
            **traj_stats,
        }
    return by_task


def aggregate_harness(trials_by_task: dict[str, dict[str, Any]], task_order: list[str]) -> dict[str, Any]:
    rows = [trials_by_task[t] for t in task_order if t in trials_by_task]
    valid = [r for r in rows if r["outcome"] != "infra_error"]
    passes = [r for r in valid if r["passed"]]
    timeouts = [r for r in valid if r["outcome"] == "timeout"]
    secs = [r["agent_sec"] for r in valid if r["agent_sec"] is not None]
    total_in = sum(r["input_tokens"] for r in valid)
    total_cache = sum(r["cached_tokens"] for r in valid)
    total_out = sum(r["output_tokens"] for r in valid)

    agg_tools: dict[str, int] = {}
    for r in valid:
        for k, v in r["tool_counts"].items():
            agg_tools[k] = agg_tools.get(k, 0) + v

    return {
        "completed_trials": len(rows),
        "valid_trials": len(valid),
        "passes": len(passes),
        "pass_rate": round(len(passes) / len(valid), 4) if valid else 0.0,
        "timeouts": len(timeouts),
        "timeout_rate": round(len(timeouts) / len(valid), 4) if valid else 0.0,
        "median_agent_sec": round(statistics.median(secs), 1) if secs else None,
        "mean_agent_sec": round(statistics.mean(secs), 1) if secs else None,
        "total_input_tokens": total_in,
        "total_cached_tokens": total_cache,
        "total_output_tokens": total_out,
        "overall_cache_hit_rate": round(total_cache / total_in, 4) if total_in > 0 else None,
        "total_agent_steps": sum(r["agent_steps"] for r in valid),
        "total_tool_calls": sum(r["total_tool_calls"] for r in valid),
        "tool_usage_breakdown": dict(sorted(agg_tools.items(), key=lambda kv: (-kv[1], kv[0]))),
    }


def render_markdown(summary: dict[str, Any]) -> str:
    runs = summary["runs"]
    run_keys = list(runs.keys())
    lines = [
        "# FrontierHarness 30-Task Controlled Evaluation Summary",
        "",
        "## 1. Unified Experimental Protocol",
        "",
        f"- **Dataset**: `{summary['dataset']}` ({summary['task_count']} high-discrimination tasks)",
        f"- **Model & Endpoint**: `{summary['protocol']['model']}` via `{summary['protocol']['base_url_host']}` (`{summary['protocol']['api_protocol']}`, `reasoning_effort={summary['protocol']['reasoning_effort']}`)",
        f"- **Sandbox & Timeout Cap**: Container-native execution (`max_agent_timeout_sec={summary['protocol']['max_agent_timeout_sec']}s`)",
        "",
        "## 2. Aggregate Scorecard",
        "",
        "| Metric | " + " | ".join(f"`{k}`" for k in run_keys) + " |",
        "|---|" + "|".join("---:" for _ in run_keys) + "|",
    ]

    def row(label: str, fn) -> str:
        return f"| {label} | " + " | ".join(str(fn(runs[k]["aggregate"])) for k in run_keys) + " |"

    lines.extend(
        [
            row("**Pass Rate**", lambda a: f"**{a['pass_rate']*100:.2f}%** ({a['passes']}/{a['valid_trials']})"),
            row("Timeout Rate", lambda a: f"{a['timeout_rate']*100:.2f}% ({a['timeouts']}/{a['valid_trials']})"),
            row("Median Agent Time (s)", lambda a: f"{a['median_agent_sec']}s"),
            row("Mean Agent Time (s)", lambda a: f"{a['mean_agent_sec']}s"),
            row("Total Input Tokens", lambda a: f"{a['total_input_tokens']:,}"),
            row("Total Output Tokens", lambda a: f"{a['total_output_tokens']:,}"),
            row("Cache Hit Rate", lambda a: f"{(a['overall_cache_hit_rate'] or 0)*100:.2f}%"),
            row("Total Agent Steps", lambda a: f"{a['total_agent_steps']:,}"),
            row("Total Tool Calls", lambda a: f"{a['total_tool_calls']:,}"),
            "",
            "## 3. Per-Dimension Pass Rate Breakdown",
            "",
            "| Dimension | Tasks | " + " | ".join(f"`{k}`" for k in run_keys) + " |",
            "|---|---:|" + "|".join("---:" for _ in run_keys) + "|",
        ]
    )

    for dim, dstats in summary["by_dimension"].items():
        cells = []
        for k in run_keys:
            s = dstats["runs"][k]
            cells.append(f"{s['passes']}/{s['total']} ({s['pass_rate']*100:.1f}%)")
        lines.append(f"| `{dim}` | {dstats['task_count']} | " + " | ".join(cells) + " |")

    lines.extend(
        [
            "",
            "## 4. Per-Task Results & Trajectory Metrics",
            "",
            "| # | Task | Dimension | "
            + " | ".join(f"`{k}` (Outcome / Time / Steps / OutTok)" for k in run_keys)
            + " |",
            "|---:|---|---|" + "|".join("---" for _ in run_keys) + "|",
        ]
    )

    for item in summary["per_task"]:
        cells = []
        for k in run_keys:
            tr = item["runs"].get(k)
            if not tr:
                cells.append("N/A")
            else:
                badge = "PASS" if tr["passed"] else tr["outcome"].upper()
                sec = f"{tr['agent_sec']:.0f}s" if tr["agent_sec"] is not None else "-"
                cells.append(f"**{badge}** ({sec}, {tr['agent_steps']} st, {tr['output_tokens']:,} tok)")
        lines.append(
            f"| {item['rank']} | `{item['task_name']}` | `{item['dimension']}` | "
            + " | ".join(cells)
            + " |"
        )

    lines.extend(["", "## 5. Tool Call Distribution", ""])
    for k in run_keys:
        lines.append(f"### `{k}`")
        tb = runs[k]["aggregate"]["tool_usage_breakdown"]
        if not tb:
            lines.append("- (no tool calls recorded)")
        else:
            for tname, cnt in tb.items():
                lines.append(f"- `{tname}`: {cnt}")
        lines.append("")

    return "\n".join(lines) + "\n"


def main() -> int:
    parser = argparse.ArgumentParser(description="Summarize Harbor 30-task evaluation jobs")
    parser.add_argument(
        "--job",
        action="append",
        required=True,
        help="Label=JobDir mapping, e.g. codex=eval/results/ref-codex-30",
    )
    parser.add_argument("--json-out", type=Path, required=True)
    parser.add_argument("--md-out", type=Path, required=True)
    args = parser.parse_args()

    sel_doc = json.loads(SELECTED_TASKS_JSON.read_text())
    tasks_meta = sel_doc["tasks"]
    task_order = [t["task_name"] for t in tasks_meta]

    runs: dict[str, Any] = {}
    loaded_trials: dict[str, dict[str, dict[str, Any]]] = {}

    for spec in args.job:
        label, raw_path = spec.split("=", 1)
        jdir = Path(raw_path).resolve()
        tmap = load_job_trials(jdir)
        loaded_trials[label] = tmap
        runs[label] = {
            "job_dir": str(jdir.relative_to(EVAL_DIR.parent)),
            "aggregate": aggregate_harness(tmap, task_order),
        }

    by_dim: dict[str, Any] = {}
    for t in tasks_meta:
        dim = t["evaluation_dimension"]
        if dim not in by_dim:
            by_dim[dim] = {
                "task_count": 0,
                "runs": {label: {"passes": 0, "total": 0, "pass_rate": 0.0} for label in runs},
            }
        by_dim[dim]["task_count"] += 1
        for label in runs:
            tr = loaded_trials[label].get(t["task_name"])
            if tr and tr["outcome"] != "infra_error":
                by_dim[dim]["runs"][label]["total"] += 1
                if tr["passed"]:
                    by_dim[dim]["runs"][label]["passes"] += 1

    for dim, d in by_dim.items():
        for label, s in d["runs"].items():
            s["pass_rate"] = round(s["passes"] / s["total"], 4) if s["total"] else 0.0

    per_task = []
    for t in tasks_meta:
        tname = t["task_name"]
        per_task.append(
            {
                "rank": t["rank"],
                "task_name": tname,
                "subset": t["subset"],
                "category": t["category"],
                "dimension": t["evaluation_dimension"],
                "effective_eval_timeout_sec": t["effective_eval_timeout_sec"],
                "runs": {label: loaded_trials[label].get(tname) for label in runs},
            }
        )

    summary = {
        "generated_at": datetime.now(timezone.utc).isoformat().replace("+00:00", "Z"),
        "dataset": sel_doc["dataset_package"],
        "task_count": len(tasks_meta),
        "protocol": sel_doc["unified_eval_protocol"],
        "runs": runs,
        "by_dimension": by_dim,
        "per_task": per_task,
    }

    args.json_out.parent.mkdir(parents=True, exist_ok=True)
    args.json_out.write_text(json.dumps(summary, ensure_ascii=False, indent=2) + "\n")
    args.md_out.parent.mkdir(parents=True, exist_ok=True)
    args.md_out.write_text(render_markdown(summary))
    print(f"Wrote {args.json_out} and {args.md_out}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
