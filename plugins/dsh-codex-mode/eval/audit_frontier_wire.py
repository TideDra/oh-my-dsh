"""Inspect Responses captures, never publish raw tasks, text, images or headers."""

import argparse
import json
import re
from collections import Counter, defaultdict
from datetime import datetime
from hashlib import sha256
from pathlib import Path
from statistics import mean, median


def digest(item):
    return sha256(
        json.dumps(item, ensure_ascii=False, sort_keys=True, separators=(",", ":")).encode()
    ).hexdigest()


def duration(data):
    return (
        datetime.fromisoformat(data["finished_at"]) - datetime.fromisoformat(data["started_at"])
    ).total_seconds()


def reads(p):
    return json.loads(p.read_text())


def parts(items):
    return [
        part.get("text", "")
        for item in items
        if item.get("role") == "developer"
        for part in item.get("content", [])
        if isinstance(part, dict)
    ]


def invariant(body):
    return {k: v for k, v in body.items() if k not in {"input", "client_metadata", "prompt_cache_key"}}


def restored_prefix(items):
    # Native forks deserialize the parent history; an omitted reasoning
    # content field then serializes as null. Preserve the raw test too.
    return [dict({"content": None}, **i) if i.get("type") == "reasoning" else i for i in items]


def normalized_input(items):
    result = []
    for i in items:
        val = {k: v for k, v in i.items() if k != "id"}
        if i.get("role") == "developer" and i["type"] == "message":
            content = []
            for c in i["content"]:
                t = c.get("text", "")
                if t.startswith("<skills_instructions>"):
                    continue
                if t.startswith("<tools>"):
                    t = t.replace("- goals: Tools in the goals namespace.\n", "")
                if t.startswith(("<current_time_reminder>", "<developer_instructions>")):
                    t = re.sub(r"\d{4}-\d\d-\d\d \d\d:\d\d:\d\d UTC", "<timestamp>", t)
                content.append({**c, "text": t})
            val["content"] = content
        result.append(val)
    return result


def token_stats(records):
    u = [r.get("usage") or {} for r in records]
    return {
        "input": sum(t.get("input_tokens", 0) for t in u),
        "cached": sum((t.get("input_tokens_details") or {}).get("cached_tokens", 0) for t in u),
        "output": sum(t.get("output_tokens", 0) for t in u),
        "missing_usage": sum(not t for t in u),
    }


def inspect_trial(records, baseline, mode, trial=None):
    records.sort(key=lambda r: r["seq"])

    def meta(r):
        return r["request_body"].get("client_metadata", {})

    root = meta(records[0])
    reference = baseline[0]["request_body"]
    first = records[0]["request_body"]
    cmd_events = set()
    session_labels = Counter()
    response_failures = []
    checks = {}
    anomalies = defaultdict(list)
    flags = Counter()

    def issue(probe, ok):
        if not ok:
            anomalies[probe].append(r["seq"])

    def identical(key, a, b):
        checks[key] = a == b

    identical("raw_input", first["input"], reference["input"])
    identical("initial_context", normalized_input(first["input"]), normalized_input(reference["input"]))
    identical("initial_inference", invariant(first), invariant(reference))
    identical("base", first["input"][1]["content"], reference["input"][1]["content"])
    identical("tools", first["input"][0]["tools"], reference["input"][0]["tools"])
    identical("seq", [x["seq"] for x in records], list(range(1, len(records) + 1)))
    streams = defaultdict(list)
    tools = Counter()
    roles = Counter()
    counts = Counter()
    http = Counter()
    fork_summaries = []
    completion_types = Counter()
    for r in records:
        if "outputs" not in r:
            raise ValueError("Use an instrumented docker-proxy-bridge.mjs with output item capture")
        for output in r["outputs"]:
            completion_types[output.get("type", "unknown")] += 1
    for r in records:
        b = r["request_body"]
        inp = b.get("input", [])
        m = meta(r)
        thread = m.get("thread_id")
        child = thread != root.get("thread_id")
        streams[thread].append(r)
        roles["child" if child else "root"] += 1
        http[str(r["response_status"])] += 1
        counts[str(r.get("response_completion_status"))] += 1
        if r.get("error") or r["response_completion_status"] != "completed":
            reason = str(r.get("error"))
            label = (
                "stale_response_id"
                if "previous_response_id" in reason
                else "disconnected"
                if "client_disconnected" in reason
                else "ws_unavailable"
                if "Websocket connection became unavailable" in reason
                else "other"
            )
            response_failures.append(
                {
                    "seq": r["seq"],
                    "reason": label,
                    "continued": any(
                        x["seq"] > r["seq"]
                        and meta(x).get("thread_id") == thread
                        and x.get("response_completion_status") == "completed"
                        for x in records
                    ),
                }
            )
        if r.get("error"):
            err = r["error"]
            code = err.get("code") if isinstance(err, dict) else err
            flags["err:" + (str(code)[:42] if code else "unknown")] += 1
        for o in r.get("outputs", []):
            if "name" in o:
                tools[o["name"]] += 1
        issue("cache_key", bool(b.get("prompt_cache_key")))
        issue(
            "roles",
            all(
                i.get("role") in ("user", "assistant", "developer", "system")
                for i in inp
                if i["type"] == "message"
            ),
        )
        if r.get("response_completion_status") == "completed":
            issue(
                "successful_stream",
                r["response_status"] == 200
                and r["response_model"] == "gpt-6.3-astra"
                and r.get("usage") is not None,
            )
        issue("response_model", r.get("response_model") in (None, "gpt-6.3-astra"))
        issue("model", b.get("model") == "gpt-6.3-astra")
        issue(
            "reasoning",
            b.get("reasoning")
            == {"effort": "xhigh" if mode == "ultra" else "disabled", "context": "all_turns"},
        )
        issue("include", b.get("include") == ["reasoning.encrypted_content"])
        issue("settings", invariant(b) == invariant(reference))
        issue("thread", bool(thread) and bool(m.get("turn_id")))
        issue(
            "correlation",
            m.get("session_id") == root.get("session_id")
            and m.get("root_turn_id") == root.get("turn_id"),
        )
        issue(
            "headers",
            all(
                k in r["request_headers"]
                for k in [
                    "thread-id",
                    "x-codex-window-id",
                    "x-codex-turn-metadata",
                    "x-openai-internal-codex-responses-lite",
                ]
            ),
        )
        issue("tool_signature", inp[0].get("tools") == reference["input"][0]["tools"])
        issue("base", inp[1].get("content") == reference["input"][1]["content"])
        if not child:
            issue("root_prefix", inp[: len(first["input"])] == first["input"])
        else:
            issue("parent", bool(m.get("parent_turn_id")) and bool(m.get("x-codex-parent-thread-id")))
        texts = parts(inp)
        proactive = any(t.startswith("<multi_agent_mode>Proactive") for t in texts)
        persistent = any(t.startswith("<persistent_mode>") for t in texts)
        issue("mode", proactive == (mode == "ultra") and persistent == (mode == "persistent"))
        for i in inp:
            if i.get("role") != "developer":
                continue
            for c in i.get("content") or []:
                t = c.get("text", "")
                if t.startswith("<command_sessions>") and (thread, i.get("id")) not in cmd_events:
                    cmd_events.add((thread, i.get("id")))
                    session_labels[
                        "running" if ">running" in t else "exited" if ">exited" in t else "none"
                    ] += 1
        reminders = [t for t in texts if t.startswith("<current_time_reminder>")]
        if mode == "persistent" and not child:
            if len(reminders) < len(streams[thread]):
                flags["requests_fewer_reminders_than_steps"] += 1
            issue("deadline", sum("The task deadline is " in t for t in texts) == 1)
            issue("reminder", bool(reminders))
            times = [
                datetime.strptime(
                    t, "<current_time_reminder>It is %Y-%m-%d %H:%M:%S UTC.</current_time_reminder>"
                )
                for t in reminders
            ]
            issue("time_order", times == sorted(times))
            deadlines = [re.search(r"The task deadline is (.+? UTC)\.", t) for t in texts]
            deadlines = [datetime.strptime(m[1], "%Y-%m-%d %H:%M:%S UTC") for m in deadlines if m]
            issue(
                "budget_24h",
                bool(
                    deadlines and times and 0 <= 86400 - (deadlines[0] - times[0]).total_seconds() < 120
                ),
            )
        if any(t.startswith("<command_sessions>") for t in texts):
            flags["requests_with_command_state"] += 1
        if any(t.startswith("<skills_instructions>") for t in texts):
            flags["requests_with_skills"] += 1
        if any(t.startswith("<tools>") and "- goals:" in t for t in texts):
            flags["requests_with_goals"] += 1
        known = {}
        replied = set()
        ids = set()
        for i in inp:
            typ = i["type"]
            cid = i.get("call_id")
            iid = i.get("id")
            if iid:
                if iid in ids:
                    flags["duplicate_item_ids"] += 1
                ids.add(iid)
                if "_" not in iid:
                    flags["unprefixed_item_ids"] += 1
                    issue("unprefixed_item_ids", False)
            if typ == "reasoning" and i.get("content") == []:
                flags["empty_reasoning_content"] += 1
                issue("empty_reasoning_content", False)
            if typ in ("function_call", "custom_tool_call"):
                issue("unique_call_id", bool(cid) and cid not in known)
                known[cid] = i
                issue("exec_type", (i.get("name") == "exec") == (typ == "custom_tool_call"))
            if typ in ("function_call_output", "custom_tool_call_output"):
                issue(
                    "paired",
                    cid in known and known[cid]["type"] + "_output" == typ and cid not in replied,
                )
                replied.add(cid)
            if typ == "agent_message":
                issue(
                    "mail_shape",
                    bool(i.get("author")) and bool(i.get("recipient")) and bool(i.get("id")),
                )
                if any(c["type"] == "encrypted_content" for c in i["content"]):
                    flags["encrypted_mail_occurrences"] += 1
            if typ == "message" and i.get("role") == "user":
                if any("<codex-encrypted-message>" in c.get("text", "") for c in i.get("content", [])):
                    issue("opaque_envelope", False)
        issue("answered", set(known) == replied)

    # A completed call must be replayed in the same thread if it continues.
    # Input has its own allocated IDs. Match by call_id and name.
    for thread, rs in streams.items():
        for previous, r in zip(rs, rs[1:]):
            if previous.get("response_completion_status") != "completed":
                continue
            calls = {i.get("call_id"): i for i in r["request_body"]["input"] if "name" in i}
            for tool in previous.get("outputs", []):
                if tool.get("type") not in ("custom_tool_call", "function_call"):
                    continue
                c = calls.get(tool.get("call_id"), {})
                issue(
                    "replay_call",
                    c.get("name") == tool.get("name") and c.get("type") == tool.get("type"),
                )
                issue("replay_namespace", c.get("namespace") == tool.get("namespace"))
        if thread == root["thread_id"]:
            continue
        r = rs[0]
        b = r["request_body"]
        inp = b["input"]
        fork = any(
            "You are now a newly spawned child agent." in c.get("text", "")
            for i in inp
            if i["type"] == "message"
            for c in i.get("content", [])
        )
        if not fork:
            issue(
                "fork_missing_handoff",
                not any(
                    i.get("name") == "spawn_agent"
                    and json.loads(i["arguments"]).get("fork_turns", "all") == "all"
                    and any(
                        j.get("recipient", "").split("/")[-1]
                        == json.loads(i["arguments"]).get("task_name")
                        for j in inp
                        if j["type"] == "agent_message"
                    )
                    for pr in streams.get(meta(r).get("x-codex-parent-thread-id"), [])
                    for i in pr["request_body"]["input"]
                ),
            )
            flags["fresh_spawns"] += 1
            continue
        flags["forks"] += 1
        anchor = next(
            idx
            for idx, i in enumerate(inp)
            if any(
                "You are now a newly spawned child agent." in c.get("text", "")
                for c in i.get("content") or []
            )
        )
        new_task = next(
            (
                i
                for i in inp[anchor:]
                if i["type"] == "agent_message" and i.get("recipient", "").startswith("/root/")
            ),
            None,
        )
        parent = meta(r).get("x-codex-parent-thread-id")
        if parent not in streams:
            issue("fork_parent", False)
            continue
        prs = streams[parent]
        parent_input = prs[0]["request_body"]["input"]
        matching = False
        spawn_call = None
        for pr in prs:
            for output in pr.get("outputs", []):
                if output.get("name") != "spawn_agent":
                    continue
                if any(
                    i.get("call_id") == output.get("call_id") and i.get("name") == "spawn_agent"
                    for i in inp[:anchor]
                ):
                    parent_input = pr["request_body"]["input"]
                    matching = True
                    spawn_call = output.get("call_id")
        summary = {
            "matched_parent_call": matching,
            "exact_parent_prefix": inp[: len(parent_input)] == parent_input,
            "equivalent_parent_prefix": restored_prefix(inp[: len(parent_input)])
            == restored_prefix(parent_input),
            "preserved_prior_tools": sum(i.get("type", "").endswith("_output") for i in parent_input),
            "same_cache_key": b.get("prompt_cache_key")
            == prs[0]["request_body"].get("prompt_cache_key"),
            "closed_spawn": any(
                i["type"] == "function_call_output"
                and i.get("call_id") == spawn_call
                and i.get("output") == "aborted"
                for i in inp[:anchor]
            ),
            "handoff_developer": inp[anchor].get("role") == "developer",
            "role_update": any(
                t.startswith("<multi_agent_role>You are an agent") for t in parts(inp[anchor:])
            ),
            "tool_retirement": any(
                t.startswith("The following tools are no longer available") for t in parts(inp[anchor:])
            ),
            "encrypted_task": bool(
                new_task and any(c["type"] == "encrypted_content" for c in new_task["content"])
            ),
        }
        for key, val in summary.items():
            if key not in ("preserved_prior_tools", "exact_parent_prefix"):
                issue("fork_" + key, val)
        fork_summaries.append(summary)

    def end(r):
        return datetime.fromisoformat(r["ts"]).timestamp() + r["duration_ms"] / 1000

    root_end = max(map(end, streams[root["thread_id"]]))
    start = datetime.fromisoformat(records[0]["ts"]).timestamp()
    result = {
        "first_body_sha256": digest(first),
        "output_item_types": dict(completion_types),
        "requests": len(records),
        "http": dict(http),
        "terminal": dict(counts),
        "threads": len(streams),
        "request_roles": dict(roles),
        "command_events": dict(session_labels),
        "response_failures": response_failures,
        "root_elapsed_s": round(root_end - start, 3),
        "after_root_s": round(max(map(end, records)) - root_end, 3),
        "flags": dict(flags),
        "output_tools": dict(tools),
        "checks": checks,
        "forks": fork_summaries,
        "anomalies": {k: sorted(set(v)) for k, v in anomalies.items()},
        **token_stats(records),
    }
    if trial:
        result.update(
            reward=(((trial.get("verifier_result") or {}).get("rewards") or {}).get("reward")),
            exception=(trial.get("exception_info") or {}).get("exception_type"),
            checksum=trial.get("task_checksum"),
            agent_time_s=round(duration(trial["agent_execution"]), 3)
            if trial.get("agent_execution", {}).get("finished_at")
            else None,
        )
    return result


def read_rows(file):
    return sorted(
        (json.loads(line) for line in file.open() if line.strip()), key=lambda row: row["seq"]
    )


def inspect_job(d):
    mode = "persistent" if "persistent" in d.name else "ultra"
    results = {}
    job = reads(d / "result.json")
    config = reads(d / "config.json")
    if config["agents"][0]["kwargs"]["reasoning_effort"] != mode:
        raise ValueError(f"Wrong mode for {d.name}")
    if config["agents"][0]["model_name"] != "openai/gpt-6.3-astra":
        raise ValueError(f"Wrong model for {d.name}")
    for f in sorted(d.glob("wire-captures/*.jsonl")):
        ref = d.parent / ("codex-" + mode) / "wire-captures" / f.name
        if not ref.exists():
            raise ValueError("Missing native reference: " + str(ref))
        trials = list(d.glob(f.stem + "__*/result.json"))
        if len(trials) > 1:
            raise ValueError("retries require separate auditing: " + f.stem)
        rows = read_rows(f)
        if not rows:
            continue
        results[f.stem] = inspect_trial(
            rows, read_rows(ref), mode, reads(trials[0]) if trials else None
        )
    times = [r["agent_time_s"] for r in results.values() if r.get("agent_time_s") is not None]

    def total(field):
        return sum(v[field] for v in results.values())

    def counts(field):
        return dict(sum((Counter(r[field]) for r in results.values()), Counter()))

    summary = {
        "trials": len(times),
        "exceptions": dict(Counter(v["exception"] for v in results.values() if v.get("exception"))),
        "pass_no_exception": sum(
            v.get("reward") == 1 and not v.get("exception") for v in results.values()
        ),
        "route": config["agents"][0]["model_name"],
        "n_concurrent_trials": config.get("orchestrator", config)["n_concurrent_trials"],
        "max_timeout_sec": config["agents"][0]["max_timeout_sec"],
        "pass": sum(r.get("reward") == 1 for r in results.values()),
        "tasks": config["datasets"][0]["task_names"],
        "retries": job["stats"]["n_retries"],
        "wall_s": round(duration(job), 2) if job.get("finished_at") else None,
        "mean_s": round(mean(times), 2) if times else None,
        "median_s": round(median(times), 2) if times else None,
        "http": counts("http"),
        "terminal": counts("terminal"),
        "flags": counts("flags"),
        "request_roles": counts("request_roles"),
        "output_item_types": counts("output_item_types"),
        "tools": counts("output_tools"),
        "checks": counts("checks"),
        "command_events": counts("command_events"),
        "response_failures": dict(
            Counter(f["reason"] for t in results.values() for f in t["response_failures"])
        ),
        "issues": dict(
            sum(
                (Counter({k: len(v) for k, v in r["anomalies"].items()}) for r in results.values()),
                Counter(),
            )
        ),
        **{k: total(k) for k in ["requests", "input", "cached", "output", "missing_usage"]},
    }
    return {"stats": summary, "tasks": results}


if __name__ == "__main__":
    ap = argparse.ArgumentParser()
    ap.add_argument("jobs", type=Path)
    ap.add_argument("--out", type=Path, required=True)
    args = ap.parse_args()
    out = {}
    for d in sorted(args.jobs.glob("*")):
        if not re.fullmatch(r"(dsh-)?codex-(ultra|persistent)(-fixed)?", d.name):
            continue
        if not (d / "result.json").exists():
            continue
        result = inspect_job(d)
        out[d.name] = result
        r = result["stats"]
        print(
            d.name,
            r["trials"],
            r["pass"],
            r["mean_s"],
            r["requests"],
            r["terminal"],
            r["issues"],
            r["checks"],
        )
    expected = {
        h + mode + suffix
        for h, suffix in [("codex-", ""), ("dsh-codex-", ""), ("dsh-codex-", "-fixed")]
        for mode in ["ultra", "persistent"]
    }
    if set(out) != expected:
        raise SystemExit("Missing jobs: " + str(sorted(expected - set(out))))
    manifest = None
    for key, job in out.items():
        current = {k: v.get("checksum") for k, v in job["tasks"].items()}
        if (
            job["stats"]["wall_s"] is None
            or set(current) != set(job["stats"]["tasks"])
            or job["stats"]["trials"] != 10
            or not all(current.values())
            or job["stats"]["retries"]
        ):
            raise SystemExit("Job incomplete, missing captures/checksums or retries: " + key)
        if manifest is not None and current != manifest:
            raise SystemExit("Mismatched task checksums: " + key)
        manifest = current
    args.out.write_text(json.dumps(out, indent=2, sort_keys=True) + "\n")
    for key, job in out.items():
        # The initial DSH jobs are the saved negative controls. Their
        # discrepancies remain in the report but don't fail the repaired build.
        if key.startswith("dsh-") and not key.endswith("-fixed"):
            continue
        if job["stats"]["issues"] or any(
            not ok
            for trial in job["tasks"].values()
            for name, ok in trial["checks"].items()
            if name != "raw_input"
        ):
            raise SystemExit("Unexpected protocol differences in " + key)
