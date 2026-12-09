#!/usr/bin/env python3
"""Rigorous Statistical Variance & Paired Re-Evaluation Analyzer for `dsh-agy-mode`.

Compares closed-source `agy 1.5.9` (`agy-native`) and `@local/dsh-agy-mode` (`dsh-agy`)
across Run 1 and Run 2 (simultaneous `-n 3` + `-n 3` time-matched paired run) on all 30
FrontierHarness tasks (`gemini-4-hydrogen`, `reasoning_effort=xhigh`).

Outputs:
  - `eval/results/r2-variance-verification.json`
  - `eval/results/r2-variance-verification.md`
"""

from __future__ import annotations

import argparse
import json
import math
import random
import statistics
from datetime import datetime, timezone
from math import comb
from pathlib import Path
from typing import Any

EVAL_DIR = Path(__file__).resolve().parent
PROJECT_ROOT = EVAL_DIR.parent
SELECTED_TASKS_JSON = EVAL_DIR / "selected-30-tasks.json"
BIO_TASKS = frozenset({"dna-assembly", "dna-insert"})


def parse_iso(ts: str | None) -> datetime | None:
    if not ts:
        return None
    try:
        return datetime.fromisoformat(ts.replace("Z", "+00:00"))
    except ValueError:
        return None


def duration_sec(timing: dict[str, Any] | None) -> float | None:
    if not isinstance(timing, dict):
        return None
    s = parse_iso(timing.get("started_at"))
    f = parse_iso(timing.get("finished_at"))
    if s and f:
        return round((f - s).total_seconds(), 2)
    return None


def percentile(sorted_vals: list[float], pct: float) -> float | None:
    if not sorted_vals:
        return None
    if len(sorted_vals) == 1:
        return round(sorted_vals[0], 2)
    idx = (len(sorted_vals) - 1) * pct
    lo = math.floor(idx)
    hi = math.ceil(idx)
    if lo == hi:
        return round(sorted_vals[lo], 2)
    return round(sorted_vals[lo] + (sorted_vals[hi] - sorted_vals[lo]) * (idx - lo), 2)


def wilson_ci(k: int, n: int, z: float = 1.959963984540054) -> tuple[float, float]:
    """95% Wilson score interval for binomial proportion k/n."""
    if n <= 0:
        return (0.0, 0.0)
    p = k / n
    z2 = z * z
    denom = 1.0 + z2 / n
    center = (p + z2 / (2.0 * n)) / denom
    half = (z / denom) * math.sqrt((p * (1.0 - p) / n) + (z2 / (4.0 * n * n)))
    return (round(max(0.0, center - half), 4), round(min(1.0, center + half), 4))


def _betainc_reg(a: float, b: float, x: float) -> float:
    """Regularized incomplete beta I_x(a, b) via Lentz continued fraction."""
    if x <= 0.0:
        return 0.0
    if x >= 1.0:
        return 1.0
    if x > (a + 1.0) / (a + b + 2.0):
        return 1.0 - _betainc_reg(b, a, 1.0 - x)

    lbeta = math.lgamma(a + b) - math.lgamma(a) - math.lgamma(b)
    front = math.exp(a * math.log(x) + b * math.log(1.0 - x) + lbeta) / a

    eps = 1e-14
    fpmin = 1e-300
    qab = a + b
    qap = a + 1.0
    qam = a - 1.0
    c = 1.0
    d = 1.0 - qab * x / qap
    if abs(d) < fpmin:
        d = fpmin
    d = 1.0 / d
    h = d
    for m in range(1, 201):
        m2 = 2 * m
        aa = m * (b - m) * x / ((qam + m2) * (a + m2))
        d = 1.0 + aa * d
        if abs(d) < fpmin:
            d = fpmin
        c = 1.0 + aa / c
        if abs(c) < fpmin:
            c = fpmin
        d = 1.0 / d
        h *= d * c
        aa = -(a + m) * (qab + m) * x / ((a + m2) * (qap + m2))
        d = 1.0 + aa * d
        if abs(d) < fpmin:
            d = fpmin
        c = 1.0 + aa / c
        if abs(c) < fpmin:
            c = fpmin
        d = 1.0 / d
        delta = d * c
        h *= delta
        if abs(delta - 1.0) < eps:
            break
    return front * h


def clopper_pearson_ci(k: int, n: int, alpha: float = 0.05) -> tuple[float, float]:
    """Exact Clopper-Pearson (1-alpha) binomial interval via bisection on Beta CDF."""
    if n <= 0:
        return (0.0, 0.0)
    if k <= 0:
        lo = 0.0
    else:
        lo_a, lo_b = 0.0, 1.0
        for _ in range(64):
            mid = 0.5 * (lo_a + lo_b)
            # P(X >= k) = I_p(k, n - k + 1) = alpha / 2
            if _betainc_reg(k, n - k + 1, mid) < alpha / 2.0:
                lo_a = mid
            else:
                lo_b = mid
        lo = 0.5 * (lo_a + lo_b)

    if k >= n:
        hi = 1.0
    else:
        hi_a, hi_b = 0.0, 1.0
        for _ in range(64):
            mid = 0.5 * (hi_a + hi_b)
            # P(X <= k) = 1 - I_p(k + 1, n - k) = alpha / 2 -> I_p = 1 - alpha/2
            if _betainc_reg(k + 1, n - k, mid) < 1.0 - alpha / 2.0:
                hi_a = mid
            else:
                hi_b = mid
        hi = 0.5 * (hi_a + hi_b)
    return (round(lo, 4), round(hi, 4))


def mcnemar_exact_test(
    pairs: list[tuple[bool, bool]],
) -> dict[str, Any]:
    """Exact two-sided McNemar test on paired boolean outcomes (a_pass, b_pass).

    n11: both pass
    n10: A pass, B fail (b)
    n01: A fail, B pass (c)
    n00: both fail
    """
    n11 = sum(1 for a, b in pairs if a and b)
    n10 = sum(1 for a, b in pairs if a and not b)
    n01 = sum(1 for a, b in pairs if not a and b)
    n00 = sum(1 for a, b in pairs if not a and not b)
    nd = n10 + n01
    if nd == 0:
        exact_p = 1.0
        mid_p = 1.0
        chi2_cc = 0.0
    else:
        k_min = min(n10, n01)
        tail = sum(comb(nd, i) for i in range(0, k_min + 1)) / (2**nd)
        exact_p = min(1.0, 2.0 * tail)
        prob_eq = comb(nd, k_min) / (2**nd)
        mid_p = max(0.0, min(1.0, exact_p - prob_eq))
        chi2_cc = ((abs(n10 - n01) - 1.0) ** 2) / nd if abs(n10 - n01) > 0 else 0.0

    n_total = len(pairs)
    diff_pp = ((n11 + n01) - (n11 + n10)) / n_total if n_total else 0.0
    # Paired Wald/Agresti-Min style SE for difference in correlated proportions
    # Var(p_B - p_A) = (n10 + n01 - (n01 - n10)^2 / N) / N^2
    if n_total > 0:
        var_diff = max(0.0, (nd - ((n01 - n10) ** 2) / n_total) / (n_total * n_total))
        se_diff = math.sqrt(var_diff)
        ci_lo = round(diff_pp - 1.959963984540054 * se_diff, 4)
        ci_hi = round(diff_pp + 1.959963984540054 * se_diff, 4)
    else:
        se_diff = 0.0
        ci_lo, ci_hi = 0.0, 0.0

    # Cohen's kappa for agreement
    p_obs = (n11 + n00) / n_total if n_total else 1.0
    pa = (n11 + n10) / n_total if n_total else 0.0
    pb = (n11 + n01) / n_total if n_total else 0.0
    p_exp = pa * pb + (1.0 - pa) * (1.0 - pb)
    kappa = (p_obs - p_exp) / (1.0 - p_exp) if abs(1.0 - p_exp) > 1e-12 else 1.0

    return {
        "n_pairs": n_total,
        "both_pass_n11": n11,
        "first_only_n10": n10,
        "second_only_n01": n01,
        "both_fail_n00": n00,
        "discordant_pairs": nd,
        "agreement_rate": round(p_obs, 4),
        "cohen_kappa": round(kappa, 4),
        "diff_second_minus_first": round(diff_pp, 4),
        "paired_diff_95_ci": [ci_lo, ci_hi],
        "exact_p_two_sided": round(exact_p, 6),
        "mid_p_two_sided": round(mid_p, 6),
        "chi2_continuity_corrected": round(chi2_cc, 4),
    }


def task_cluster_paired_sign_test(
    task_diffs: list[float], n_boot: int = 20000, seed: int = 42
) -> dict[str, Any]:
    """Exact paired sign-flip permutation test + cluster bootstrap CI over M=30 tasks.

    Each task i has `d_i = mean_pass_B(i) - mean_pass_A(i) in {-1, -0.5, 0, +0.5, +1}`.
    Valid without independence assumptions across repeats of the same task!
    """
    m = len(task_diffs)
    if m == 0:
        return {}
    obs_mean = sum(task_diffs) / m
    non_zero = [d for d in task_diffs if abs(d) > 1e-12]
    nz = len(non_zero)
    if nz == 0:
        exact_perm_p = 1.0
    else:
        # Exact enumeration across all 2^nz sign flips (nz <= 30; typically nz <= 12 -> <= 4096 states!)
        obs_sum = abs(sum(non_zero))
        if nz <= 20:
            extreme = 0
            total_states = 1 << nz
            for mask in range(total_states):
                s = 0.0
                for bit in range(nz):
                    s += non_zero[bit] if ((mask >> bit) & 1) else -non_zero[bit]
                if abs(s) >= obs_sum - 1e-12:
                    extreme += 1
            exact_perm_p = extreme / total_states
        else:
            rng = random.Random(seed)
            extreme = 0
            for _ in range(n_boot):
                s = sum(d if rng.random() < 0.5 else -d for d in non_zero)
                if abs(s) >= obs_sum - 1e-12:
                    extreme += 1
            exact_perm_p = extreme / n_boot

    rng = random.Random(seed)
    boot_means = sorted(
        sum(task_diffs[rng.randrange(m)] for _ in range(m)) / m for _ in range(n_boot)
    )
    ci_lo = boot_means[int(0.025 * n_boot)]
    ci_hi = boot_means[int(0.975 * n_boot)]
    return {
        "n_tasks": m,
        "non_zero_task_diffs": nz,
        "mean_diff_second_minus_first": round(obs_mean, 4),
        "cluster_bootstrap_95_ci": [round(ci_lo, 4), round(ci_hi, 4)],
        "exact_sign_permutation_p_two_sided": round(exact_perm_p, 6),
    }


def inspect_trial_deep(trial_dir: Path, is_agy_native: bool) -> dict[str, Any]:
    """Extract trajectory steps, tool calls, wakeup count, tool errors, and 413/400/bio-gate signals."""
    traj_path = trial_dir / "agent" / "trajectory.json"
    tool_counts: dict[str, int] = {}
    agent_steps = 0
    system_wakeups = 0
    tool_errors = 0
    http_413_400 = 0
    image_offloads = 0

    if traj_path.exists():
        try:
            traj = json.loads(traj_path.read_text())
            for st in traj.get("steps", []):
                src = st.get("source")
                msg = str(st.get("message") or "")
                if src in ("user", "system") and "<SYSTEM_MESSAGE>" in msg:
                    system_wakeups += 1
                if src == "agent":
                    agent_steps += 1
                    for tc in st.get("tool_calls") or []:
                        fn = tc.get("function_name") or "unknown"
                        tool_counts[fn] = tool_counts.get(fn, 0) + 1
                    obs = st.get("observation") or {}
                    for r in obs.get("results") or []:
                        extra = r.get("extra") or {}
                        c = str(r.get("content") or "")
                        if (
                            extra.get("status") in ("ERROR", "FAILED")
                            or c.startswith("Error:")
                            or "Encountered error" in c
                            or c.startswith("Failed to ")
                        ):
                            tool_errors += 1
        except Exception:
            pass

    if not is_agy_native:
        sess_path = trial_dir / "agent" / "dsh-session.jsonl"
        if sess_path.exists():
            sess_wakeups = 0
            for ln in sess_path.read_text(errors="replace").splitlines():
                ln = ln.strip()
                if not ln:
                    continue
                if '"type":"image/offload"' in ln:
                    image_offloads += 1
                try:
                    ev = json.loads(ln)
                except Exception:
                    continue
                etype = ev.get("type")
                edata = ev.get("data") or {}
                if etype == "user/message" and "<SYSTEM_MESSAGE>" in json.dumps(edata.get("content") or ""):
                    sess_wakeups += 1
                elif etype == "turn/end":
                    err_str = json.dumps(edata)
                    if "413" in err_str or "400" in err_str or "max_prompt_images" in err_str:
                        http_413_400 += 1
            system_wakeups = sess_wakeups
    else:
        raw_t = trial_dir / "agent" / "antigravity-cli.trajectory.jsonl"
        if raw_t.exists():
            txt = raw_t.read_text(errors="replace")
            system_wakeups = txt.count('"EPHEMERAL_MESSAGE"')
            for ln in txt.splitlines():
                if '"ERROR"' in ln and ("413" in ln or "Request Entity Too Large" in ln):
                    http_413_400 += 1

    return {
        "has_trajectory": traj_path.exists(),
        "agent_steps": agent_steps,
        "total_tool_calls": sum(tool_counts.values()),
        "tool_counts": dict(sorted(tool_counts.items(), key=lambda kv: (-kv[1], kv[0]))),
        "system_wakeups": system_wakeups,
        "tool_errors": tool_errors,
        "http_413_400_count": http_413_400,
        "image_offloads": image_offloads,
    }


def load_run(job_dir: Path, is_agy_native: bool) -> dict[str, Any]:
    by_task: dict[str, dict[str, Any]] = {}
    earliest_start: datetime | None = None
    latest_finish: datetime | None = None

    for result_file in sorted(job_dir.glob("*/result.json")):
        trial_dir = result_file.parent
        try:
            res = json.loads(result_file.read_text())
        except Exception:
            continue
        raw_task = res.get("task_name")
        if not raw_task:
            continue
        tname = str(raw_task).split("/")[-1]

        s_dt = parse_iso((res.get("agent_execution") or {}).get("started_at")) or parse_iso(
            res.get("started_at")
        )
        f_dt = parse_iso((res.get("verifier") or {}).get("finished_at")) or parse_iso(
            res.get("finished_at")
        )
        job_s_dt = parse_iso(res.get("started_at")) or s_dt
        if job_s_dt and (earliest_start is None or job_s_dt < earliest_start):
            earliest_start = job_s_dt
        if f_dt and (latest_finish is None or f_dt > latest_finish):
            latest_finish = f_dt

        ver = res.get("verifier_result") or {}
        reward = float((ver.get("rewards") or {}).get("reward") or 0.0)
        passed = reward >= 1.0
        exc = res.get("exception_info") or {}
        exc_type = exc.get("exception_type")
        is_timeout = exc_type == "AgentTimeoutError"

        ares = res.get("agent_result") or {}
        n_in = int(ares.get("n_input_tokens") or 0)
        n_cache = int(ares.get("n_cache_tokens") or 0)
        n_out = int(ares.get("n_output_tokens") or 0)

        agent_sec = duration_sec(res.get("agent_execution"))
        ver_sec = duration_sec(res.get("verifier"))
        deep = inspect_trial_deep(trial_dir, is_agy_native=is_agy_native)

        is_zero_token_bio_gate = (n_in == 0 and n_out == 0 and not passed)
        outcome = "pass" if passed else ("timeout" if is_timeout else "fail")

        by_task[tname] = {
            "trial_name": res.get("trial_name") or trial_dir.name,
            "trial_dir": str(trial_dir.relative_to(PROJECT_ROOT)),
            "started_at": s_dt.isoformat().replace("+00:00", "Z") if s_dt else None,
            "finished_at": f_dt.isoformat().replace("+00:00", "Z") if f_dt else None,
            "reward": reward,
            "passed": passed,
            "outcome": outcome,
            "exception_type": exc_type,
            "agent_sec": agent_sec,
            "verifier_sec": ver_sec,
            "input_tokens": n_in,
            "cached_tokens": n_cache,
            "output_tokens": n_out,
            "cache_hit_rate": round(n_cache / n_in, 4) if n_in > 0 else None,
            "zero_token_gate": is_zero_token_bio_gate,
            **deep,
        }

    wall_sec = (
        round((latest_finish - earliest_start).total_seconds(), 2)
        if earliest_start and latest_finish
        else None
    )
    return {
        "job_dir": str(job_dir.relative_to(PROJECT_ROOT)),
        "started_at_utc": earliest_start.isoformat().replace("+00:00", "Z") if earliest_start else None,
        "finished_at_utc": latest_finish.isoformat().replace("+00:00", "Z") if latest_finish else None,
        "job_wall_sec": wall_sec,
        "by_task": by_task,
    }


def summarize_single_run(
    run_data: dict[str, Any],
    task_order: list[str],
    ref_by_task: dict[str, dict[str, Any]] | None = None,
) -> dict[str, Any]:
    bt = run_data["by_task"]
    rows = [bt[t] for t in task_order if t in bt]
    n = len(rows)
    passes = sum(1 for r in rows if r["passed"])
    non_bio_rows = [bt[t] for t in task_order if t in bt and t not in BIO_TASKS]
    nb_n = len(non_bio_rows)
    nb_passes = sum(1 for r in non_bio_rows if r["passed"])

    timeouts = sum(1 for r in rows if r["outcome"] == "timeout")
    non_zero_tok = sum(1 for r in rows if (r["input_tokens"] > 0 or r["output_tokens"] > 0))
    zero_tok_tasks = [t for t in task_order if t in bt and bt[t]["zero_token_gate"]]

    secs = sorted(r["agent_sec"] for r in rows if r["agent_sec"] is not None)
    sum_sec = round(sum(secs), 2) if secs else 0.0
    total_steps = sum(r["agent_steps"] for r in rows)
    total_tools = sum(r["total_tool_calls"] for r in rows)
    total_err = sum(r["tool_errors"] for r in rows)
    total_wakeups = sum(r["system_wakeups"] for r in rows)
    total_413_400 = sum(r["http_413_400_count"] for r in rows)
    total_in = sum(r["input_tokens"] for r in rows)
    total_cache = sum(r["cached_tokens"] for r in rows)
    total_out = sum(r["output_tokens"] for r in rows)

    agg_tools: dict[str, int] = {}
    for r in rows:
        for k, v in r["tool_counts"].items():
            agg_tools[k] = agg_tools.get(k, 0) + v

    co_passed = None
    if ref_by_task is not None:
        ratios = []
        c_secs = []
        r_secs = []
        for t in task_order:
            c = bt.get(t)
            rf = ref_by_task.get(t)
            if c and rf and c["passed"] and rf["passed"] and (c["agent_sec"] or 0) > 0 and (rf["agent_sec"] or 0) > 0:
                c_secs.append(c["agent_sec"])
                r_secs.append(rf["agent_sec"])
                ratios.append(c["agent_sec"] / rf["agent_sec"])
        if ratios:
            co_passed = {
                "count": len(ratios),
                "cand_median_sec": round(statistics.median(c_secs), 2),
                "ref_median_sec": round(statistics.median(r_secs), 2),
                "median_ratio_vs_ref": round(statistics.median(ratios), 4),
                "geomean_ratio_vs_ref": round(math.exp(sum(math.log(x) for x in ratios) / len(ratios)), 4),
            }

    return {
        "job_dir": run_data["job_dir"],
        "started_at_utc": run_data["started_at_utc"],
        "finished_at_utc": run_data["finished_at_utc"],
        "job_wall_sec": run_data["job_wall_sec"],
        "n_trials": n,
        "passes": passes,
        "pass_rate": round(passes / n, 4) if n else 0.0,
        "wilson_95_ci": list(wilson_ci(passes, n)),
        "clopper_pearson_95_ci": list(clopper_pearson_ci(passes, n)),
        "non_bio_n": nb_n,
        "non_bio_passes": nb_passes,
        "non_bio_pass_rate": round(nb_passes / nb_n, 4) if nb_n else 0.0,
        "non_bio_wilson_95_ci": list(wilson_ci(nb_passes, nb_n)),
        "timeouts": timeouts,
        "timeout_rate": round(timeouts / n, 4) if n else 0.0,
        "non_zero_token_trials": non_zero_tok,
        "zero_token_tasks": zero_tok_tasks,
        "median_agent_sec": round(statistics.median(secs), 1) if secs else None,
        "mean_agent_sec": round(statistics.mean(secs), 1) if secs else None,
        "p90_agent_sec": percentile(secs, 0.90),
        "sum_agent_sec": sum_sec,
        "mean_sec_per_step": round(sum_sec / total_steps, 2) if total_steps > 0 else None,
        "co_passed_vs_paired_ref": co_passed,
        "total_input_tokens": total_in,
        "total_cached_tokens": total_cache,
        "total_output_tokens": total_out,
        "cache_hit_rate": round(total_cache / total_in, 4) if total_in > 0 else None,
        "total_agent_steps": total_steps,
        "total_tool_calls": total_tools,
        "tool_errors": total_err,
        "tool_error_rate": round(total_err / total_tools, 4) if total_tools > 0 else 0.0,
        "system_wakeups": total_wakeups,
        "http_413_400_count": total_413_400,
        "tool_usage_breakdown": dict(sorted(agg_tools.items(), key=lambda kv: (-kv[1], kv[0]))),
    }


def summarize_pooled_two_runs(
    r1: dict[str, Any],
    r2: dict[str, Any],
    task_order: list[str],
    ref_r1: dict[str, Any] | None = None,
    ref_r2: dict[str, Any] | None = None,
) -> dict[str, Any]:
    bt1 = r1["by_task"]
    bt2 = r2["by_task"]
    rows_all = [bt1[t] for t in task_order if t in bt1] + [bt2[t] for t in task_order if t in bt2]
    n_all = len(rows_all)
    passes_all = sum(1 for r in rows_all if r["passed"])

    nb_rows = [bt1[t] for t in task_order if t in bt1 and t not in BIO_TASKS] + [
        bt2[t] for t in task_order if t in bt2 and t not in BIO_TASKS
    ]
    nb_n = len(nb_rows)
    nb_passes = sum(1 for r in nb_rows if r["passed"])

    pass_union = sum(
        1 for t in task_order if (bt1.get(t, {}).get("passed") or bt2.get(t, {}).get("passed"))
    )
    pass_both = sum(
        1 for t in task_order if (bt1.get(t, {}).get("passed") and bt2.get(t, {}).get("passed"))
    )
    nb_union = sum(
        1
        for t in task_order
        if t not in BIO_TASKS and (bt1.get(t, {}).get("passed") or bt2.get(t, {}).get("passed"))
    )
    nb_both = sum(
        1
        for t in task_order
        if t not in BIO_TASKS and (bt1.get(t, {}).get("passed") and bt2.get(t, {}).get("passed"))
    )

    # Cluster bootstrap 95% CI over 30 tasks (resampling tasks with replacement preserves within-task correlation)
    task_means = [
        0.5 * (float(bt1[t]["passed"]) + float(bt2[t]["passed"]))
        for t in task_order
        if t in bt1 and t in bt2
    ]
    rng = random.Random(42)
    m = len(task_means)
    boot = sorted(
        sum(task_means[rng.randrange(m)] for _ in range(m)) / m for _ in range(20000)
    )
    cluster_ci = [round(boot[int(0.025 * 20000)], 4), round(boot[int(0.975 * 20000)], 4)]

    secs = sorted(r["agent_sec"] for r in rows_all if r["agent_sec"] is not None)
    total_in = sum(r["input_tokens"] for r in rows_all)
    total_cache = sum(r["cached_tokens"] for r in rows_all)
    total_out = sum(r["output_tokens"] for r in rows_all)

    pooled_copass = None
    if ref_r1 is not None and ref_r2 is not None:
        ratios = []
        c_secs = []
        r_secs = []
        for bt_c, bt_r in ((bt1, ref_r1["by_task"]), (bt2, ref_r2["by_task"])):
            for t in task_order:
                c = bt_c.get(t)
                rf = bt_r.get(t)
                if c and rf and c["passed"] and rf["passed"] and (c["agent_sec"] or 0) > 0 and (rf["agent_sec"] or 0) > 0:
                    c_secs.append(c["agent_sec"])
                    r_secs.append(rf["agent_sec"])
                    ratios.append(c["agent_sec"] / rf["agent_sec"])
        if ratios:
            pooled_copass = {
                "count": len(ratios),
                "cand_median_sec": round(statistics.median(c_secs), 2),
                "ref_median_sec": round(statistics.median(r_secs), 2),
                "median_ratio_vs_ref": round(statistics.median(ratios), 4),
                "geomean_ratio_vs_ref": round(math.exp(sum(math.log(x) for x in ratios) / len(ratios)), 4),
            }

    return {
        "n_trials": n_all,
        "passes": passes_all,
        "mean_pass_rate": round(passes_all / n_all, 4) if n_all else 0.0,
        "wilson_95_ci_iid": list(wilson_ci(passes_all, n_all)),
        "clopper_pearson_95_ci_iid": list(clopper_pearson_ci(passes_all, n_all)),
        "cluster_bootstrap_95_ci_by_task": cluster_ci,
        "pass_at_2_union_30": pass_union,
        "pass_at_2_rate": round(pass_union / 30, 4),
        "pass_hat_2_consistent_30": pass_both,
        "pass_hat_2_rate": round(pass_both / 30, 4),
        "non_bio_n_trials": nb_n,
        "non_bio_passes": nb_passes,
        "non_bio_mean_pass_rate": round(nb_passes / nb_n, 4) if nb_n else 0.0,
        "non_bio_wilson_95_ci_iid": list(wilson_ci(nb_passes, nb_n)),
        "non_bio_pass_at_2_union_28": nb_union,
        "non_bio_pass_hat_2_consistent_28": nb_both,
        "median_agent_sec": round(statistics.median(secs), 1) if secs else None,
        "mean_agent_sec": round(statistics.mean(secs), 1) if secs else None,
        "p90_agent_sec": percentile(secs, 0.90),
        "total_input_tokens": total_in,
        "total_cached_tokens": total_cache,
        "total_output_tokens": total_out,
        "cache_hit_rate": round(total_cache / total_in, 4) if total_in > 0 else None,
        "pooled_co_passed_vs_ref": pooled_copass,
    }


def build_report(
    agy_r1_dir: Path,
    dsh_r1_dir: Path,
    agy_r2_dir: Path,
    dsh_r2_dir: Path,
) -> dict[str, Any]:
    sel_doc = json.loads(SELECTED_TASKS_JSON.read_text())
    tasks_meta = sel_doc["tasks"]
    task_order = [t["task_name"] for t in tasks_meta]

    agy_r1 = load_run(agy_r1_dir, is_agy_native=True)
    dsh_r1 = load_run(dsh_r1_dir, is_agy_native=False)
    agy_r2 = load_run(agy_r2_dir, is_agy_native=True)
    dsh_r2 = load_run(dsh_r2_dir, is_agy_native=False)

    sum_agy_r1 = summarize_single_run(agy_r1, task_order, ref_by_task=agy_r1["by_task"])
    sum_dsh_r1 = summarize_single_run(dsh_r1, task_order, ref_by_task=agy_r1["by_task"])
    sum_agy_r2 = summarize_single_run(agy_r2, task_order, ref_by_task=agy_r2["by_task"])
    sum_dsh_r2 = summarize_single_run(dsh_r2, task_order, ref_by_task=agy_r2["by_task"])

    pooled_agy = summarize_pooled_two_runs(agy_r1, agy_r2, task_order, ref_r1=agy_r1, ref_r2=agy_r2)
    pooled_dsh = summarize_pooled_two_runs(dsh_r1, dsh_r2, task_order, ref_r1=agy_r1, ref_r2=agy_r2)

    # Paired boolean vectors
    def get_pairs(bt_a: dict[str, Any], bt_b: dict[str, Any], exclude_bio: bool = False):
        return [
            (bool(bt_a[t]["passed"]), bool(bt_b[t]["passed"]))
            for t in task_order
            if t in bt_a and t in bt_b and (not exclude_bio or t not in BIO_TASKS)
        ]

    r1_all_pairs = get_pairs(agy_r1["by_task"], dsh_r1["by_task"], exclude_bio=False)
    r1_nb_pairs = get_pairs(agy_r1["by_task"], dsh_r1["by_task"], exclude_bio=True)
    r2_all_pairs = get_pairs(agy_r2["by_task"], dsh_r2["by_task"], exclude_bio=False)
    r2_nb_pairs = get_pairs(agy_r2["by_task"], dsh_r2["by_task"], exclude_bio=True)

    agy_r1_r2_pairs = get_pairs(agy_r1["by_task"], agy_r2["by_task"], exclude_bio=False)
    agy_r1_r2_nb_pairs = get_pairs(agy_r1["by_task"], agy_r2["by_task"], exclude_bio=True)
    dsh_r1_r2_pairs = get_pairs(dsh_r1["by_task"], dsh_r2["by_task"], exclude_bio=False)
    dsh_r1_r2_nb_pairs = get_pairs(dsh_r1["by_task"], dsh_r2["by_task"], exclude_bio=True)

    pooled_60_pairs = r1_all_pairs + r2_all_pairs
    pooled_56_nb_pairs = r1_nb_pairs + r2_nb_pairs

    task_diffs_all = [
        0.5 * (float(dsh_r1["by_task"][t]["passed"]) + float(dsh_r2["by_task"][t]["passed"]))
        - 0.5 * (float(agy_r1["by_task"][t]["passed"]) + float(agy_r2["by_task"][t]["passed"]))
        for t in task_order
        if t in agy_r1["by_task"] and t in agy_r2["by_task"] and t in dsh_r1["by_task"] and t in dsh_r2["by_task"]
    ]
    task_diffs_nb = [
        0.5 * (float(dsh_r1["by_task"][t]["passed"]) + float(dsh_r2["by_task"][t]["passed"]))
        - 0.5 * (float(agy_r1["by_task"][t]["passed"]) + float(agy_r2["by_task"][t]["passed"]))
        for t in task_order
        if t not in BIO_TASKS
        and t in agy_r1["by_task"]
        and t in agy_r2["by_task"]
        and t in dsh_r1["by_task"]
        and t in dsh_r2["by_task"]
    ]

    # Task-by-task flip matrix
    per_task_matrix = []
    agy_internal_flips = []
    dsh_internal_flips = []
    r2_discordant_agy_only = []
    r2_discordant_dsh_only = []
    systematic_2_0_agy_only = []
    systematic_2_0_dsh_only = []

    for meta in tasks_meta:
        t = meta["task_name"]
        ar1 = agy_r1["by_task"].get(t, {})
        ar2 = agy_r2["by_task"].get(t, {})
        dr1 = dsh_r1["by_task"].get(t, {})
        dr2 = dsh_r2["by_task"].get(t, {})

        p_ar1 = bool(ar1.get("passed"))
        p_ar2 = bool(ar2.get("passed"))
        p_dr1 = bool(dr1.get("passed"))
        p_dr2 = bool(dr2.get("passed"))

        agy_k = int(p_ar1) + int(p_ar2)
        dsh_k = int(p_dr1) + int(p_dr2)

        agy_flip = (
            "PASS->FAIL" if (p_ar1 and not p_ar2) else ("FAIL->PASS" if (not p_ar1 and p_ar2) else "STABLE")
        )
        dsh_flip = (
            "PASS->FAIL" if (p_dr1 and not p_dr2) else ("FAIL->PASS" if (not p_dr1 and p_dr2) else "STABLE")
        )
        if agy_flip != "STABLE":
            agy_internal_flips.append({"task": t, "transition": agy_flip})
        if dsh_flip != "STABLE":
            dsh_internal_flips.append({"task": t, "transition": dsh_flip})
        if p_ar2 and not p_dr2:
            r2_discordant_agy_only.append(t)
        elif p_dr2 and not p_ar2:
            r2_discordant_dsh_only.append(t)

        if agy_k == 2 and dsh_k == 0:
            systematic_2_0_agy_only.append(t)
        elif dsh_k == 2 and agy_k == 0:
            systematic_2_0_dsh_only.append(t)

        pattern = f"{int(p_ar1)}{int(p_ar2)}|{int(p_dr1)}{int(p_dr2)}"
        per_task_matrix.append(
            {
                "rank": meta["rank"],
                "task_name": t,
                "dimension": meta["evaluation_dimension"],
                "is_bio_task": t in BIO_TASKS,
                "pattern_agy12_dsh12": pattern,
                "agy_passes_of_2": agy_k,
                "dsh_passes_of_2": dsh_k,
                "agy_r1_to_r2": agy_flip,
                "dsh_r1_to_r2": dsh_flip,
                "agy_r1": {
                    "outcome": ar1.get("outcome"),
                    "agent_sec": ar1.get("agent_sec"),
                    "steps": ar1.get("agent_steps"),
                    "input_tokens": ar1.get("input_tokens"),
                    "output_tokens": ar1.get("output_tokens"),
                    "zero_token_gate": ar1.get("zero_token_gate"),
                },
                "agy_r2": {
                    "outcome": ar2.get("outcome"),
                    "started_at": ar2.get("started_at"),
                    "agent_sec": ar2.get("agent_sec"),
                    "steps": ar2.get("agent_steps"),
                    "input_tokens": ar2.get("input_tokens"),
                    "output_tokens": ar2.get("output_tokens"),
                    "zero_token_gate": ar2.get("zero_token_gate"),
                },
                "dsh_r1": {
                    "outcome": dr1.get("outcome"),
                    "agent_sec": dr1.get("agent_sec"),
                    "steps": dr1.get("agent_steps"),
                    "input_tokens": dr1.get("input_tokens"),
                    "output_tokens": dr1.get("output_tokens"),
                    "zero_token_gate": dr1.get("zero_token_gate"),
                },
                "dsh_r2": {
                    "outcome": dr2.get("outcome"),
                    "started_at": dr2.get("started_at"),
                    "agent_sec": dr2.get("agent_sec"),
                    "steps": dr2.get("agent_steps"),
                    "input_tokens": dr2.get("input_tokens"),
                    "output_tokens": dr2.get("output_tokens"),
                    "zero_token_gate": dr2.get("zero_token_gate"),
                    "http_413_400_count": dr2.get("http_413_400_count"),
                    "image_offloads": dr2.get("image_offloads"),
                },
            }
        )

    bio_gate_audit = {}
    for bt_name in sorted(BIO_TASKS):
        bio_gate_audit[bt_name] = {
            "agy_r1": {k: agy_r1["by_task"].get(bt_name, {}).get(k) for k in ("outcome", "started_at", "finished_at", "agent_sec", "agent_steps", "input_tokens", "output_tokens", "zero_token_gate")},
            "dsh_r1": {k: dsh_r1["by_task"].get(bt_name, {}).get(k) for k in ("outcome", "started_at", "finished_at", "agent_sec", "agent_steps", "input_tokens", "output_tokens", "zero_token_gate")},
            "agy_r2": {k: agy_r2["by_task"].get(bt_name, {}).get(k) for k in ("outcome", "started_at", "finished_at", "agent_sec", "agent_steps", "input_tokens", "output_tokens", "zero_token_gate")},
            "dsh_r2": {k: dsh_r2["by_task"].get(bt_name, {}).get(k) for k in ("outcome", "started_at", "finished_at", "agent_sec", "agent_steps", "input_tokens", "output_tokens", "zero_token_gate")},
        }

    return {
        "generated_at": datetime.now(timezone.utc).isoformat().replace("+00:00", "Z"),
        "protocol": {
            "dataset": sel_doc["dataset_package"],
            "task_count": 30,
            "model": "gemini-4-hydrogen",
            "reasoning_effort": "xhigh",
            "endpoint": "http://localhost:4141/v1",
            "r1_schedule": "sequential -n 6 (agy-native in morning UTC, dsh-agy-v2 in evening UTC)",
            "r2_schedule": "simultaneous time-matched paired run: agy-native (-n 3) + dsh-agy-pure (-n 3) = 6 total host concurrency",
            "dsh_r2_purity": "100% disassembled agy 1.5.9 media.CompressMedia (maxWireBytes=5MiB, maxSide=2000, quality=85, pngThreshold=128KiB, smallerAsJPEG<=3/4, max-media-attachments=15), zero custom 4.5MB/413 heuristics",
        },
        "single_runs": {
            "agy_native_r1": sum_agy_r1,
            "dsh_agy_v2_r1": sum_dsh_r1,
            "agy_native_r2": sum_agy_r2,
            "dsh_agy_pure_r2": sum_dsh_r2,
        },
        "pooled_two_runs_n60": {
            "agy_native_pooled": pooled_agy,
            "dsh_agy_pooled": pooled_dsh,
        },
        "hypothesis_tests": {
            "run1_agy_vs_dsh_all30": mcnemar_exact_test(r1_all_pairs),
            "run1_agy_vs_dsh_nonbio28": mcnemar_exact_test(r1_nb_pairs),
            "run2_simultaneous_agy_vs_dsh_all30": mcnemar_exact_test(r2_all_pairs),
            "run2_simultaneous_agy_vs_dsh_nonbio28": mcnemar_exact_test(r2_nb_pairs),
            "within_agy_native_r1_vs_r2_all30": mcnemar_exact_test(agy_r1_r2_pairs),
            "within_agy_native_r1_vs_r2_nonbio28": mcnemar_exact_test(agy_r1_r2_nb_pairs),
            "within_dsh_agy_r1_vs_r2_all30": mcnemar_exact_test(dsh_r1_r2_pairs),
            "within_dsh_agy_r1_vs_r2_nonbio28": mcnemar_exact_test(dsh_r1_r2_nb_pairs),
            "pooled_n60_mcnemar_agy_vs_dsh_all60": mcnemar_exact_test(pooled_60_pairs),
            "pooled_n56_mcnemar_agy_vs_dsh_nonbio56": mcnemar_exact_test(pooled_56_nb_pairs),
            "task_cluster_sign_permutation_all30": task_cluster_paired_sign_test(task_diffs_all),
            "task_cluster_sign_permutation_nonbio28": task_cluster_paired_sign_test(task_diffs_nb),
        },
        "flip_summary": {
            "within_agy_native_r1_to_r2_flip_count": len(agy_internal_flips),
            "within_agy_native_r1_to_r2_flips": agy_internal_flips,
            "within_dsh_agy_r1_to_r2_flip_count": len(dsh_internal_flips),
            "within_dsh_agy_r1_to_r2_flips": dsh_internal_flips,
            "r2_same_window_discordant_count": len(r2_discordant_agy_only) + len(r2_discordant_dsh_only),
            "r2_agy_pass_dsh_fail": r2_discordant_agy_only,
            "r2_dsh_pass_agy_fail": r2_discordant_dsh_only,
            "systematic_2of2_agy_vs_0of2_dsh": systematic_2_0_agy_only,
            "systematic_2of2_dsh_vs_0of2_agy": systematic_2_0_dsh_only,
        },
        "biosecurity_gate_same_window_audit": bio_gate_audit,
        "per_task_matrix": per_task_matrix,
    }


def render_markdown(rep: dict[str, Any]) -> str:
    sr = rep["single_runs"]
    pl = rep["pooled_two_runs_n60"]
    ht = rep["hypothesis_tests"]
    fs = rep["flip_summary"]
    bio = rep["biosecurity_gate_same_window_audit"]

    a1 = sr["agy_native_r1"]
    d1 = sr["dsh_agy_v2_r1"]
    a2 = sr["agy_native_r2"]
    d2 = sr["dsh_agy_pure_r2"]
    ap = pl["agy_native_pooled"]
    dp = pl["dsh_agy_pooled"]

    t_r2 = ht["run2_simultaneous_agy_vs_dsh_all30"]
    t_r2_nb = ht["run2_simultaneous_agy_vs_dsh_nonbio28"]
    t_p60 = ht["pooled_n60_mcnemar_agy_vs_dsh_all60"]
    t_p56 = ht["pooled_n56_mcnemar_agy_vs_dsh_nonbio56"]
    t_cl30 = ht["task_cluster_sign_permutation_all30"]
    t_cl28 = ht["task_cluster_sign_permutation_nonbio28"]
    t_agy_self = ht["within_agy_native_r1_vs_r2_all30"]
    t_dsh_self = ht["within_dsh_agy_r1_vs_r2_all30"]

    def fmt_ci(ci: list[float]) -> str:
        return f"[{ci[0]*100:.1f}%, {ci[1]*100:.1f}%]"

    def fmt_diff_ci(ci: list[float]) -> str:
        return f"[{ci[0]*100:+.1f}pp, {ci[1]*100:+.1f}pp]"

    def fmt_copass(cp: dict[str, Any] | None) -> str:
        if not cp:
            return "—"
        return f"n={cp['count']}, med `{cp['median_ratio_vs_ref']:.3f}x`, geo `{cp['geomean_ratio_vs_ref']:.3f}x`"

    lines = [
        "# Controlled Time-Matched Paired Re-Evaluation & Variance Analysis (`agy 1.5.9` vs Purified `@local/dsh-agy-mode`)",
        "",
        "## 1. Experimental Design & Fairness Controls",
        "",
        f"- **Dataset**: `{rep['protocol']['dataset']}` (all 30 selected tasks)",
        f"- **Model & Endpoint**: `{rep['protocol']['model']}` (`reasoning_effort={rep['protocol']['reasoning_effort']}`) @ `{rep['protocol']['endpoint']}`",
        "- **Run 2 Simultaneous Paired Design**: `ref-agy-r2-hydrogen-30` (`agy-native`, `-n 3` via `0.0.0.0:4142`) and `cand-dsh-agy-pure-r2-hydrogen-30` (`dsh-agy`, `-n 3` via `172.17.0.1:4141`) executed concurrently in the **exact same UTC time window** (`3 + 3 = 6 <= 6` total host concurrency) to eliminate time-of-day and upstream safety-gate drift.",
        f"- **Run 2 Candidate Purity**: {rep['protocol']['dsh_r2_purity']}.",
        f"- **Run 2 UTC Windows**: `agy-native` `{a2['started_at_utc']}` -> `{a2['finished_at_utc']}` (`{a2['job_wall_sec']}s`) | `dsh-agy-pure` `{d2['started_at_utc']}` -> `{d2['finished_at_utc']}` (`{d2['job_wall_sec']}s`).",
        "",
        "## 2. Run 1, Run 2, and Pooled Two-Run (`N=60`) Scorecard",
        "",
        "| Metric | `agy-native` R1 (`N=30`) | `dsh-agy-v2` R1 (`N=30`) | `agy-native` R2 (`N=30`) | `dsh-agy-pure` R2 (`N=30`) | **`agy-native` Pooled (`N=60`)** | **`dsh-agy` Pooled (`N=60`)** |",
        "|---|---:|---:|---:|---:|---:|---:|",
        f"| **Pass Rate (All 30 Tasks)** | **{a1['pass_rate']*100:.2f}%** ({a1['passes']}/30) | **{d1['pass_rate']*100:.2f}%** ({d1['passes']}/30) | **{a2['pass_rate']*100:.2f}%** ({a2['passes']}/30) | **{d2['pass_rate']*100:.2f}%** ({d2['passes']}/30) | **{ap['mean_pass_rate']*100:.2f}%** ({ap['passes']}/60) | **{dp['mean_pass_rate']*100:.2f}%** ({dp['passes']}/60) |",
        f"| 95% Wilson Score CI | {fmt_ci(a1['wilson_95_ci'])} | {fmt_ci(d1['wilson_95_ci'])} | {fmt_ci(a2['wilson_95_ci'])} | {fmt_ci(d2['wilson_95_ci'])} | {fmt_ci(ap['wilson_95_ci_iid'])} | {fmt_ci(dp['wilson_95_ci_iid'])} |",
        f"| 95% Clopper-Pearson Exact CI | {fmt_ci(a1['clopper_pearson_95_ci'])} | {fmt_ci(d1['clopper_pearson_95_ci'])} | {fmt_ci(a2['clopper_pearson_95_ci'])} | {fmt_ci(d2['clopper_pearson_95_ci'])} | {fmt_ci(ap['clopper_pearson_95_ci_iid'])} | {fmt_ci(dp['clopper_pearson_95_ci_iid'])} |",
        f"| 95% Task-Cluster Bootstrap CI | — | — | — | — | {fmt_ci(ap['cluster_bootstrap_95_ci_by_task'])} | {fmt_ci(dp['cluster_bootstrap_95_ci_by_task'])} |",
        f"| **Pass Rate (28 Non-Bio Tasks)** | **{a1['non_bio_pass_rate']*100:.2f}%** ({a1['non_bio_passes']}/28) | **{d1['non_bio_pass_rate']*100:.2f}%** ({d1['non_bio_passes']}/28) | **{a2['non_bio_pass_rate']*100:.2f}%** ({a2['non_bio_passes']}/28) | **{d2['non_bio_pass_rate']*100:.2f}%** ({d2['non_bio_passes']}/28) | **{ap['non_bio_mean_pass_rate']*100:.2f}%** ({ap['non_bio_passes']}/56) | **{dp['non_bio_mean_pass_rate']*100:.2f}%** ({dp['non_bio_passes']}/56) |",
        f"| `pass@2` Union (`r1 ∪ r2`) | — | — | — | — | **{ap['pass_at_2_union_30']}/30** ({ap['pass_at_2_rate']*100:.1f}%) | **{dp['pass_at_2_union_30']}/30** ({dp['pass_at_2_rate']*100:.1f}%) |",
        f"| `pass^2` Consistent (`r1 ∩ r2`) | — | — | — | — | **{ap['pass_hat_2_consistent_30']}/30** ({ap['pass_hat_2_rate']*100:.1f}%) | **{dp['pass_hat_2_consistent_30']}/30** ({dp['pass_hat_2_rate']*100:.1f}%) |",
        f"| Timeout Rate | {a1['timeout_rate']*100:.1f}% ({a1['timeouts']}) | {d1['timeout_rate']*100:.1f}% ({d1['timeouts']}) | {a2['timeout_rate']*100:.1f}% ({a2['timeouts']}) | {d2['timeout_rate']*100:.1f}% ({d2['timeouts']}) | — | — |",
        f"| Non-Zero Token Trials | {a1['non_zero_token_trials']}/30 | {d1['non_zero_token_trials']}/30 | {a2['non_zero_token_trials']}/30 | {d2['non_zero_token_trials']}/30 | — | — |",
        f"| HTTP 413 / 400 Multimodal Errors | {a1['http_413_400_count']} | {d1['http_413_400_count']} | {a2['http_413_400_count']} | {d2['http_413_400_count']} | — | — |",
        f"| Median / Mean Agent Time (s) | {a1['median_agent_sec']}s / {a1['mean_agent_sec']}s | {d1['median_agent_sec']}s / {d1['mean_agent_sec']}s | {a2['median_agent_sec']}s / {a2['mean_agent_sec']}s | {d2['median_agent_sec']}s / {d2['mean_agent_sec']}s | {ap['median_agent_sec']}s / {ap['mean_agent_sec']}s | {dp['median_agent_sec']}s / {dp['mean_agent_sec']}s |",
        f"| Co-Passed Timing Ratio vs Paired `agy` | `1.000x` | {fmt_copass(d1['co_passed_vs_paired_ref'])} | `1.000x` | {fmt_copass(d2['co_passed_vs_paired_ref'])} | `1.000x` | {fmt_copass(dp['pooled_co_passed_vs_ref'])} |",
        f"| Prompt Cache Hit Rate | {(a1['cache_hit_rate'] or 0)*100:.2f}% | {(d1['cache_hit_rate'] or 0)*100:.2f}% | {(a2['cache_hit_rate'] or 0)*100:.2f}% | {(d2['cache_hit_rate'] or 0)*100:.2f}% | {(ap['cache_hit_rate'] or 0)*100:.2f}% | {(dp['cache_hit_rate'] or 0)*100:.2f}% |",
        f"| Total Input / Output Tokens | {a1['total_input_tokens']/1e6:.2f}M / {a1['total_output_tokens']/1e6:.2f}M | {d1['total_input_tokens']/1e6:.2f}M / {d1['total_output_tokens']/1e6:.2f}M | {a2['total_input_tokens']/1e6:.2f}M / {a2['total_output_tokens']/1e6:.2f}M | {d2['total_input_tokens']/1e6:.2f}M / {d2['total_output_tokens']/1e6:.2f}M | {ap['total_input_tokens']/1e6:.2f}M / {ap['total_output_tokens']/1e6:.2f}M | {dp['total_input_tokens']/1e6:.2f}M / {dp['total_output_tokens']/1e6:.2f}M |",
        f"| `<SYSTEM_MESSAGE>` Wakeups / Tool Err % | {a1['system_wakeups']} / {a1['tool_error_rate']*100:.2f}% | {d1['system_wakeups']} / {d1['tool_error_rate']*100:.2f}% | {a2['system_wakeups']} / {a2['tool_error_rate']*100:.2f}% | {d2['system_wakeups']} / {d2['tool_error_rate']*100:.2f}% | — | — |",
        "",
        "## 3. Paired Statistical Hypothesis Tests (McNemar Exact & Task-Cluster Sign Permutation)",
        "",
        "| Comparison Pair | N | Both Pass (`n11`) | 1st Only (`n10`) | 2nd Only (`n01`) | Both Fail (`n00`) | Diff (`2nd - 1st`) | Paired 95% CI | McNemar Exact `p` (2-sided) | Mid-`p` |",
        "|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|",
        f"| **Run 2 Simultaneous (`agy` R2 vs `dsh-pure` R2, All 30)** | 30 | {t_r2['both_pass_n11']} | {t_r2['first_only_n10']} | {t_r2['second_only_n01']} | {t_r2['both_fail_n00']} | `{t_r2['diff_second_minus_first']*100:+.2f}pp` | {fmt_diff_ci(t_r2['paired_diff_95_ci'])} | **`{t_r2['exact_p_two_sided']:.4f}`** | `{t_r2['mid_p_two_sided']:.4f}` |",
        f"| **Run 2 Simultaneous (`agy` R2 vs `dsh-pure` R2, 28 Non-Bio)** | 28 | {t_r2_nb['both_pass_n11']} | {t_r2_nb['first_only_n10']} | {t_r2_nb['second_only_n01']} | {t_r2_nb['both_fail_n00']} | `{t_r2_nb['diff_second_minus_first']*100:+.2f}pp` | {fmt_diff_ci(t_r2_nb['paired_diff_95_ci'])} | **`{t_r2_nb['exact_p_two_sided']:.4f}`** | `{t_r2_nb['mid_p_two_sided']:.4f}` |",
        f"| Run 1 Asynchronous (`agy` R1 vs `dsh-v2` R1, All 30) | 30 | {ht['run1_agy_vs_dsh_all30']['both_pass_n11']} | {ht['run1_agy_vs_dsh_all30']['first_only_n10']} | {ht['run1_agy_vs_dsh_all30']['second_only_n01']} | {ht['run1_agy_vs_dsh_all30']['both_fail_n00']} | `{ht['run1_agy_vs_dsh_all30']['diff_second_minus_first']*100:+.2f}pp` | {fmt_diff_ci(ht['run1_agy_vs_dsh_all30']['paired_diff_95_ci'])} | `{ht['run1_agy_vs_dsh_all30']['exact_p_two_sided']:.4f}` | `{ht['run1_agy_vs_dsh_all30']['mid_p_two_sided']:.4f}` |",
        f"| Run 1 Asynchronous (`agy` R1 vs `dsh-v2` R1, 28 Non-Bio) | 28 | {ht['run1_agy_vs_dsh_nonbio28']['both_pass_n11']} | {ht['run1_agy_vs_dsh_nonbio28']['first_only_n10']} | {ht['run1_agy_vs_dsh_nonbio28']['second_only_n01']} | {ht['run1_agy_vs_dsh_nonbio28']['both_fail_n00']} | `{ht['run1_agy_vs_dsh_nonbio28']['diff_second_minus_first']*100:+.2f}pp` | {fmt_diff_ci(ht['run1_agy_vs_dsh_nonbio28']['paired_diff_95_ci'])} | `{ht['run1_agy_vs_dsh_nonbio28']['exact_p_two_sided']:.4f}` | `{ht['run1_agy_vs_dsh_nonbio28']['mid_p_two_sided']:.4f}` |",
        f"| **Within `agy-native` (`agy` R1 vs `agy` R2, All 30)** | 30 | {t_agy_self['both_pass_n11']} | {t_agy_self['first_only_n10']} | {t_agy_self['second_only_n01']} | {t_agy_self['both_fail_n00']} | `{t_agy_self['diff_second_minus_first']*100:+.2f}pp` | {fmt_diff_ci(t_agy_self['paired_diff_95_ci'])} | **`{t_agy_self['exact_p_two_sided']:.4f}`** | `{t_agy_self['mid_p_two_sided']:.4f}` |",
        f"| **Within `dsh-agy` (`dsh` R1 vs `dsh` R2, All 30)** | 30 | {t_dsh_self['both_pass_n11']} | {t_dsh_self['first_only_n10']} | {t_dsh_self['second_only_n01']} | {t_dsh_self['both_fail_n00']} | `{t_dsh_self['diff_second_minus_first']*100:+.2f}pp` | {fmt_diff_ci(t_dsh_self['paired_diff_95_ci'])} | **`{t_dsh_self['exact_p_two_sided']:.4f}`** | `{t_dsh_self['mid_p_two_sided']:.4f}` |",
        f"| **Pooled Paired (`agy` vs `dsh`, N=60 All Trials)** | 60 | {t_p60['both_pass_n11']} | {t_p60['first_only_n10']} | {t_p60['second_only_n01']} | {t_p60['both_fail_n00']} | `{t_p60['diff_second_minus_first']*100:+.2f}pp` | {fmt_diff_ci(t_p60['paired_diff_95_ci'])} | **`{t_p60['exact_p_two_sided']:.4f}`** | `{t_p60['mid_p_two_sided']:.4f}` |",
        f"| **Pooled Paired (`agy` vs `dsh`, N=56 Non-Bio Trials)** | 56 | {t_p56['both_pass_n11']} | {t_p56['first_only_n10']} | {t_p56['second_only_n01']} | {t_p56['both_fail_n00']} | `{t_p56['diff_second_minus_first']*100:+.2f}pp` | {fmt_diff_ci(t_p56['paired_diff_95_ci'])} | **`{t_p56['exact_p_two_sided']:.4f}`** | `{t_p56['mid_p_two_sided']:.4f}` |",
        "",
        f"- **Task-Cluster Exact Sign-Permutation Test (30 independent tasks, `d_i = mean(dsh_i) - mean(agy_i)`)**: mean difference `{t_cl30['mean_diff_second_minus_first']*100:+.2f}pp`, cluster-bootstrap 95% CI `{fmt_diff_ci(t_cl30['cluster_bootstrap_95_ci'])}`, exact two-sided `p = {t_cl30['exact_sign_permutation_p_two_sided']:.4f}` (`{t_cl30['non_zero_task_diffs']}` tasks with non-zero difference).",
        f"- **Task-Cluster Exact Sign-Permutation Test (28 Non-Bio tasks)**: mean difference `{t_cl28['mean_diff_second_minus_first']*100:+.2f}pp`, cluster-bootstrap 95% CI `{fmt_diff_ci(t_cl28['cluster_bootstrap_95_ci'])}`, exact two-sided `p = {t_cl28['exact_sign_permutation_p_two_sided']:.4f}` (`{t_cl28['non_zero_task_diffs']}` tasks with non-zero difference).",
        "",
        "## 4. Flip Matrix & Variance Decomposition",
        "",
        f"- **Within `agy-native` (`r1 -> r2`) internal flips**: **{fs['within_agy_native_r1_to_r2_flip_count']} / 30 tasks** ({', '.join(x['task'] + ' [' + x['transition'] + ']' for x in fs['within_agy_native_r1_to_r2_flips']) or 'none'}).",
        f"- **Within `dsh-agy` (`r1 -> r2`) internal flips**: **{fs['within_dsh_agy_r1_to_r2_flip_count']} / 30 tasks** ({', '.join(x['task'] + ' [' + x['transition'] + ']' for x in fs['within_dsh_agy_r1_to_r2_flips']) or 'none'}).",
        f"- **Run 2 Same-Window Discordant Tasks (`agy` R2 vs `dsh-pure` R2)**: **{fs['r2_same_window_discordant_count']} / 30 tasks**",
        f"  - `agy` R2 PASS / `dsh-pure` R2 FAIL ({len(fs['r2_agy_pass_dsh_fail'])}): {', '.join(f'`{t}`' for t in fs['r2_agy_pass_dsh_fail']) or 'none'}",
        f"  - `dsh-pure` R2 PASS / `agy` R2 FAIL ({len(fs['r2_dsh_pass_agy_fail'])}): {', '.join(f'`{t}`' for t in fs['r2_dsh_pass_agy_fail']) or 'none'}",
        f"- **Systematic `2/2` vs `0/2` Disagreements Across Both Runs**:",
        f"  - `agy-native` `2/2` vs `dsh-agy` `0/2` ({len(fs['systematic_2of2_agy_vs_0of2_dsh'])}): {', '.join(f'`{t}`' for t in fs['systematic_2of2_agy_vs_0of2_dsh']) or 'none'}",
        f"  - `dsh-agy` `2/2` vs `agy-native` `0/2` ({len(fs['systematic_2of2_dsh_vs_0of2_agy'])}): {', '.join(f'`{t}`' for t in fs['systematic_2of2_dsh_vs_0of2_agy']) or 'none'}",
        "",
        "## 5. Same-Window Biosecurity Gate (`dna-assembly` & `dna-insert`) Audit",
        "",
        "| Task | Harness & Run | Outcome | Started (UTC) | Agent Time | Steps | Input Tok | Output Tok | 0-Token Gate? |",
        "|---|---|---|---|---:|---:|---:|---:|:---:|",
    ]

    for btask, bmap in bio.items():
        for lbl, key in (
            ("`agy-native` R1", "agy_r1"),
            ("`dsh-agy-v2` R1", "dsh_r1"),
            ("`agy-native` R2", "agy_r2"),
            ("`dsh-agy-pure` R2", "dsh_r2"),
        ):
            row = bmap[key]
            lines.append(
                f"| `{btask}` | {lbl} | **{str(row.get('outcome') or '').upper()}** | `{row.get('started_at') or '—'}` | "
                f"{row.get('agent_sec') or 0:.1f}s | {row.get('agent_steps') or 0} | {row.get('input_tokens') or 0:,} | "
                f"{row.get('output_tokens') or 0:,} | {'YES' if row.get('zero_token_gate') else 'NO'} |"
            )

    lines.extend(
        [
            "",
            "## 6. Complete 30-Task 4-Run Flip Matrix (`agy` R1/R2 vs `dsh` R1/R2)",
            "",
            "| # | Task | Dimension | `agy` R1 | `agy` R2 | `dsh` R1 (`v2`) | `dsh` R2 (`pure`) | Score (`agy` vs `dsh`) | `agy` R1->R2 | `dsh` R1->R2 |",
            "|---:|---|---|---|---|---|---|:---:|:---:|:---:|",
        ]
    )

    def fmt_cell(c: dict[str, Any]) -> str:
        out = str(c.get("outcome") or "N/A").upper()
        sec = f"{c['agent_sec']:.0f}s" if c.get("agent_sec") is not None else "-"
        extra = ", 0-tok" if c.get("zero_token_gate") else ""
        return f"**{out}** ({sec}, {c.get('steps') or 0}st{extra})"

    for row in rep["per_task_matrix"]:
        lines.append(
            f"| {row['rank']} | `{row['task_name']}` | `{row['dimension']}` | "
            f"{fmt_cell(row['agy_r1'])} | {fmt_cell(row['agy_r2'])} | "
            f"{fmt_cell(row['dsh_r1'])} | {fmt_cell(row['dsh_r2'])} | "
            f"`{row['agy_passes_of_2']}/2` vs `{row['dsh_passes_of_2']}/2` | "
            f"`{row['agy_r1_to_r2']}` | `{row['dsh_r1_to_r2']}` |"
        )

    lines.append("")
    return "\n".join(lines)


def main() -> int:
    parser = argparse.ArgumentParser(description="Analyze Run 1 + Run 2 variance and paired fidelity")
    parser.add_argument("--agy-r1", type=Path, default=EVAL_DIR / "results" / "ref-agy-hydrogen-30")
    parser.add_argument("--dsh-r1", type=Path, default=EVAL_DIR / "results" / "cand-dsh-agy-v2-hydrogen-30")
    parser.add_argument("--agy-r2", type=Path, default=EVAL_DIR / "results" / "ref-agy-r2-hydrogen-30")
    parser.add_argument("--dsh-r2", type=Path, default=EVAL_DIR / "results" / "cand-dsh-agy-pure-r2-hydrogen-30")
    parser.add_argument("--json-out", type=Path, default=EVAL_DIR / "results" / "r2-variance-verification.json")
    parser.add_argument("--md-out", type=Path, default=EVAL_DIR / "results" / "r2-variance-verification.md")
    args = parser.parse_args()

    rep = build_report(
        agy_r1_dir=args.agy_r1.resolve(),
        dsh_r1_dir=args.dsh_r1.resolve(),
        agy_r2_dir=args.agy_r2.resolve(),
        dsh_r2_dir=args.dsh_r2.resolve(),
    )
    args.json_out.parent.mkdir(parents=True, exist_ok=True)
    args.json_out.write_text(json.dumps(rep, ensure_ascii=False, indent=2) + "\n")
    args.md_out.write_text(render_markdown(rep))
    print(f"Wrote {args.json_out} and {args.md_out}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
