#!/usr/bin/env python3
"""Summarize and compare Harbor job results across:
  - Reference (`agy-native`: Google Antigravity CLI `agy 1.5.9` via `gemini-bridge-proxy.mjs`)
  - Baseline  (`dsh-creator`: DeepSeek Harness Creator `preset-cordis`)
  - Candidate (`dsh-agy`: `@local/dsh-agy-mode`)
(and optional cross-harness references such as `dsh-codex`) on the 30 selected FrontierHarness tasks.

Computes:
  - Pass Rate, Timeout Rate, 0-token sanity count (`valid_non_zero_token_trials`)
  - Job Wall-Clock Time (`job_wall_sec`), Per-Task `agent_sec` (Median / Mean / P90 / Sum), Per-Step Latency
  - Pairwise Co-Passed Latency Ratios (Median & Geometric Mean) against the first (`--job`) reference run
  - Total Input / Cached / Output Tokens & Prompt Cache Hit Rate
  - Per-Dimension Pass Rate Breakdown & Per-Task Trajectory Table + Tool Call Distribution
"""

from __future__ import annotations

import argparse
import json
import math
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


def _percentile(sorted_vals: list[float], pct: float) -> float | None:
    if not sorted_vals:
        return None
    if len(sorted_vals) == 1:
        return round(sorted_vals[0], 2)
    idx = (len(sorted_vals) - 1) * pct
    lo = math.floor(idx)
    hi = math.ceil(idx)
    if lo == hi:
        return round(sorted_vals[lo], 2)
    val = sorted_vals[lo] + (sorted_vals[hi] - sorted_vals[lo]) * (idx - lo)
    return round(val, 2)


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


def load_job_trials(job_dir: Path) -> tuple[dict[str, dict[str, Any]], float | None]:
    by_task: dict[str, dict[str, Any]] = {}
    if not job_dir.exists():
        return by_task, None

    earliest_start: datetime | None = None
    latest_finish: datetime | None = None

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

        s_dt = _parse_iso(res.get("started_at")) or _parse_iso(
            (res.get("agent_execution") or {}).get("started_at")
        )
        f_dt = _parse_iso(res.get("finished_at")) or _parse_iso(
            (res.get("verifier") or {}).get("finished_at")
        )
        if s_dt and (earliest_start is None or s_dt < earliest_start):
            earliest_start = s_dt
        if f_dt and (latest_finish is None or f_dt > latest_finish):
            latest_finish = f_dt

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

        try:
            rel_dir = str(trial_dir.relative_to(EVAL_DIR.parent))
        except ValueError:
            rel_dir = str(trial_dir)

        by_task[task_name] = {
            "trial_name": res.get("trial_name") or trial_dir.name,
            "trial_dir": rel_dir,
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

    wall_sec = (
        round((latest_finish - earliest_start).total_seconds(), 2)
        if earliest_start and latest_finish
        else None
    )
    return by_task, wall_sec


def aggregate_harness(
    trials_by_task: dict[str, dict[str, Any]],
    task_order: list[str],
    job_wall_sec: float | None,
    ref_trials: dict[str, dict[str, Any]] | None = None,
) -> dict[str, Any]:
    rows = [trials_by_task[t] for t in task_order if t in trials_by_task]
    valid = [r for r in rows if r["outcome"] != "infra_error"]
    non_zero_tok = [r for r in valid if (r["input_tokens"] > 0 or r["output_tokens"] > 0)]
    passes = [r for r in valid if r["passed"]]
    timeouts = [r for r in valid if r["outcome"] == "timeout"]
    secs = sorted(r["agent_sec"] for r in valid if r["agent_sec"] is not None)
    total_sec = round(sum(secs), 2) if secs else 0.0
    total_steps = sum(r["agent_steps"] for r in valid)
    total_in = sum(r["input_tokens"] for r in valid)
    total_cache = sum(r["cached_tokens"] for r in valid)
    total_out = sum(r["output_tokens"] for r in valid)

    agg_tools: dict[str, int] = {}
    for r in valid:
        for k, v in r["tool_counts"].items():
            agg_tools[k] = agg_tools.get(k, 0) + v

    co_passed_stats: dict[str, Any] | None = None
    if ref_trials is not None:
        ratios: list[float] = []
        cand_secs: list[float] = []
        ref_secs: list[float] = []
        for t in task_order:
            c = trials_by_task.get(t)
            rf = ref_trials.get(t)
            if (
                c
                and rf
                and c["passed"]
                and rf["passed"]
                and (c["agent_sec"] or 0) > 0
                and (rf["agent_sec"] or 0) > 0
            ):
                cand_secs.append(c["agent_sec"])
                ref_secs.append(rf["agent_sec"])
                ratios.append(c["agent_sec"] / rf["agent_sec"])
        if ratios:
            geomean = math.exp(sum(math.log(x) for x in ratios) / len(ratios))
            co_passed_stats = {
                "count": len(ratios),
                "cand_median_sec": round(statistics.median(cand_secs), 2),
                "ref_median_sec": round(statistics.median(ref_secs), 2),
                "median_ratio_vs_ref": round(statistics.median(ratios), 4),
                "geomean_ratio_vs_ref": round(geomean, 4),
            }

    return {
        "completed_trials": len(rows),
        "valid_trials": len(valid),
        "non_zero_token_trials": len(non_zero_tok),
        "passes": len(passes),
        "pass_rate": round(len(passes) / len(valid), 4) if valid else 0.0,
        "timeouts": len(timeouts),
        "timeout_rate": round(len(timeouts) / len(valid), 4) if valid else 0.0,
        "job_wall_sec": job_wall_sec,
        "median_agent_sec": round(statistics.median(secs), 1) if secs else None,
        "mean_agent_sec": round(statistics.mean(secs), 1) if secs else None,
        "p90_agent_sec": _percentile(secs, 0.90),
        "sum_agent_sec": total_sec,
        "mean_sec_per_step": round(total_sec / total_steps, 2) if total_steps > 0 else None,
        "co_passed_vs_first_job": co_passed_stats,
        "total_input_tokens": total_in,
        "total_cached_tokens": total_cache,
        "total_output_tokens": total_out,
        "overall_cache_hit_rate": round(total_cache / total_in, 4) if total_in > 0 else None,
        "total_agent_steps": total_steps,
        "total_tool_calls": sum(r["total_tool_calls"] for r in valid),
        "tool_usage_breakdown": dict(sorted(agg_tools.items(), key=lambda kv: (-kv[1], kv[0]))),
    }


def render_markdown(summary: dict[str, Any]) -> str:
    runs = summary["runs"]
    run_keys = list(runs.keys())
    ref_key = run_keys[0] if run_keys else "ref"
    proto = summary["protocol"]
    lines = [
        "# FrontierHarness 30-Task Controlled Evaluation Summary (`gemini-4-hydrogen`)",
        "",
        "## 1. Unified Experimental Protocol",
        "",
        f"- **Dataset**: `{summary['dataset']}` ({summary['task_count']} high-discrimination Linux tasks)",
        f"- **Model & Endpoint**: `{proto['model']}` (`reasoning_effort={proto['reasoning_effort']}`) via `{proto['base_url_host']}` (`agy-native` bridged via `{proto.get('base_url_container_gemini_bridge', 'http://host.docker.internal:4142')}`)",
        f"- **Concurrency & Timeout Cap**: `n <= {proto.get('max_concurrent_trials', 6)}`, container-native execution (`max_agent_timeout_sec={proto['max_agent_timeout_sec']}s`)",
        "",
        "## 2. Aggregate Scorecard",
        "",
        "| Metric | " + " | ".join(f"`{k}`" for k in run_keys) + " |",
        "|---|" + "|".join("---:" for _ in run_keys) + "|",
    ]

    def row(label: str, fn) -> str:
        return f"| {label} | " + " | ".join(str(fn(runs[k]["aggregate"])) for k in run_keys) + " |"

    def fmt_copass(a: dict[str, Any]) -> str:
        cp = a.get("co_passed_vs_first_job")
        if not cp:
            return "—"
        return (
            f"n={cp['count']}, med `{cp['median_ratio_vs_ref']:.3f}x`, "
            f"geomean `{cp['geomean_ratio_vs_ref']:.3f}x` ({cp['cand_median_sec']}s vs {cp['ref_median_sec']}s)"
        )

    lines.extend(
        [
            row("**Pass Rate**", lambda a: f"**{a['pass_rate']*100:.2f}%** ({a['passes']}/{a['valid_trials']})"),
            row("Timeout Rate", lambda a: f"{a['timeout_rate']*100:.2f}% ({a['timeouts']}/{a['valid_trials']})"),
            row("Non-Zero Token Trials", lambda a: f"{a['non_zero_token_trials']}/{a['valid_trials']}"),
            row("Job Wall-Clock Time (s)", lambda a: f"{a['job_wall_sec']}s" if a["job_wall_sec"] is not None else "—"),
            row("Median Agent Time (s)", lambda a: f"{a['median_agent_sec']}s"),
            row("Mean Agent Time (s)", lambda a: f"{a['mean_agent_sec']}s"),
            row("P90 Agent Time (s)", lambda a: f"{a['p90_agent_sec']}s"),
            row("Mean Latency / Step (s)", lambda a: f"{a['mean_sec_per_step']}s"),
            row(f"Co-Passed Latency Ratio vs `{ref_key}`", fmt_copass),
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
                cells.append(
                    f"**{badge}** ({sec}, {tr['agent_steps']} st, {tr['output_tokens']:,} tok)"
                )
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
        help="Label=JobDir mapping (first --job serves as Co-Passed latency reference), e.g. agy-native=eval/results/ref-agy-hydrogen-30",
    )
    parser.add_argument("--json-out", type=Path, required=True)
    parser.add_argument("--md-out", type=Path, required=True)
    args = parser.parse_args()

    sel_doc = json.loads(SELECTED_TASKS_JSON.read_text())
    tasks_meta = sel_doc["tasks"]
    task_order = [t["task_name"] for t in tasks_meta]

    runs: dict[str, Any] = {}
    loaded_trials: dict[str, dict[str, dict[str, Any]]] = {}
    first_label: str | None = None

    for spec in args.job:
        label, raw_path = spec.split("=", 1)
        if first_label is None:
            first_label = label
        jdir = Path(raw_path).resolve()
        tmap, wall_sec = load_job_trials(jdir)
        loaded_trials[label] = tmap
        ref_tmap = loaded_trials[first_label] if first_label else None
        try:
            rel_jdir = str(jdir.relative_to(EVAL_DIR.parent))
        except ValueError:
            rel_jdir = str(jdir)
        runs[label] = {
            "job_dir": rel_jdir,
            "aggregate": aggregate_harness(
                tmap,
                task_order,
                job_wall_sec=wall_sec,
                ref_trials=ref_tmap,
            ),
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

    for d in by_dim.values():
        for s in d["runs"].values():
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
