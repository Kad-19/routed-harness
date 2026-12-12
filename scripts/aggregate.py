#!/usr/bin/env python3
"""Collect Harbor job outputs into runs/ and traces/, and compute every RESULTS.md figure from them.

Usage: python3 scripts/aggregate.py --A <jobdir> --B <jobdir> --Best <jobdir> [--copy]
  --copy  copy the run files into runs/<config>/<task>/ and the Best decision records into traces/
Prints the RESULTS table (markdown) and writes runs/summary.json.

Sources, per trial (all written by Harbor, Pi or the plugin; nothing is typed in by hand):
  verifier/reward.txt                pass (1) or fail (0)
  agent/pi/sessions/*.jsonl          provider-reported usage of every assistant message (Pi session file)
  agent/pacer.jsonl                  per-call latency, measured from send to end of response
  result.json                        agent_execution started_at / finished_at  -> wall-clock per task
  agent/router/*.jsonl (Best only)   decision records: switches, sub-task calls
"""
import argparse, glob, json, os, re, shutil, statistics, sys
from datetime import datetime

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
# AGG_POLICY: policy file whose prices apply to these runs (earlier pools: policy/history/).
# AGG_OUT: sub-folder of runs/ and traces/ to write into (one per model pool).
POLICY = json.load(open(os.environ.get("AGG_POLICY") or os.path.join(ROOT, "policy", "policy.json")))
OUT = os.environ.get("AGG_OUT", "")
RUNS = os.path.join(ROOT, "runs", OUT)
TRACES = os.path.join(ROOT, "traces", OUT)
REF = POLICY["reference_prices_usd_per_million_tokens"]
PAID = POLICY["prices_paid_usd_per_million_tokens"]


def heldout_ids():
    ids = []
    for line in open(os.path.join(ROOT, "HELDOUT.md")):
        m = re.match(r"^\d+\.\s*([A-Za-z0-9_.-]+):", line)
        if m:
            ids.append(m.group(1))
    return ids


def ref_key(provider, model):
    for t in POLICY["tiers"].values():
        if t["provider"] == provider and t["model"] == model:
            return t["reference_price_model"]
    k = f"{provider}/{model}"
    return k if k in REF else None


def cost(prices, u):
    if not prices:
        return {"cached": 0.0, "uncached": 0.0, "output": 0.0}
    return {
        "cached": u["cacheRead"] * prices["cache_read"] / 1e6,
        "uncached": (u["input"] * prices["input"] + u["cacheWrite"] * prices["cache_write"]) / 1e6,
        "output": u["output"] * prices["output"] / 1e6,
    }


def ts(s):
    return datetime.fromisoformat(s.replace("Z", "+00:00"))


def trial_dirs(job):
    out = {}
    for d in sorted(glob.glob(os.path.join(job, "*/"))):
        rj = os.path.join(d, "result.json")
        if not os.path.exists(rj):
            continue
        r = json.load(open(rj))
        task = r.get("task_name", "").split("/")[-1] or os.path.basename(d.rstrip("/")).rsplit("__", 1)[0]
        out[task] = d
    return out


def session_calls(d):
    calls = []
    for f in glob.glob(os.path.join(d, "agent", "pi", "sessions", "*.jsonl")):
        for line in open(f):
            try:
                e = json.loads(line)
            except json.JSONDecodeError:
                continue
            m = e.get("message") or {}
            if e.get("type") == "message" and m.get("role") == "assistant":
                u = m.get("usage") or {}
                calls.append({
                    "provider": m.get("provider"), "model": m.get("model"), "stop": m.get("stopReason"),
                    "usage": {k: int(u.get(k) or 0) for k in ("input", "output", "cacheRead", "cacheWrite")},
                })
    return calls


def router_records(d):
    recs = []
    for f in sorted(glob.glob(os.path.join(d, "agent", "router", "*.jsonl"))):
        for line in open(f):
            try:
                recs.append(json.loads(line))
            except json.JSONDecodeError:
                pass
    return recs


def summarise(config, job, ids, copy):
    trials = trial_dirs(job) if job else {}
    rows, lat, walls = [], [], []
    tot = {"cached": 0.0, "uncached": 0.0, "output": 0.0}
    ref = {"cached": 0.0, "uncached": 0.0, "output": 0.0}
    tok = {"input": 0, "cacheRead": 0, "cacheWrite": 0, "output": 0}
    passed = switches = n_calls = n_err = sub_calls = 0
    for tid in ids:
        d = trials.get(tid)
        if not d:
            rows.append({"task": tid, "status": "MISSING"})
            continue
        rew = open(os.path.join(d, "verifier", "reward.txt")).read().strip() if os.path.exists(os.path.join(d, "verifier", "reward.txt")) else None
        ok = rew is not None and float(rew) >= 1.0
        passed += ok
        r = json.load(open(os.path.join(d, "result.json")))
        ae = r.get("agent_execution") or {}
        wall = (ts(ae["finished_at"]) - ts(ae["started_at"])).total_seconds() if ae.get("finished_at") else None
        if wall is not None:
            walls.append(wall)
        calls = session_calls(d)
        recs = router_records(d)
        sub = [x for x in recs if x.get("type") == "decision" and x.get("level") == "subtask" and x.get("usage")]
        for c in calls + [{"provider": x["answered_by"]["provider"], "model": x["answered_by"]["model"], "stop": x.get("stop_reason"), "usage": x["usage"]} for x in sub]:
            n_calls += 1
            n_err += c["stop"] == "error"
            for k in tok:
                tok[k] += c["usage"][k]
            rk = ref_key(c["provider"], c["model"])
            for k, v in cost(REF.get(rk) if rk else None, c["usage"]).items():
                ref[k] += v
            for k, v in cost(PAID.get(f"{c['provider']}/{c['model']}"), c["usage"]).items():
                tot[k] += v
        sub_calls += len(sub)
        sw = sum(1 for x in recs if x.get("type") == "decision" and x.get("switched"))
        switches += sw
        pf = os.path.join(d, "agent", "pacer.jsonl")
        if os.path.exists(pf):
            for line in open(pf):
                p = json.loads(line)
                if p.get("latency_ms") is not None and p.get("stop_reason") != "error":
                    lat.append(p["latency_ms"])
        rows.append({"task": tid, "reward": rew, "passed": ok, "calls": len(calls) + len(sub), "switches": sw, "wall_s": wall,
                     "exception": bool(r.get("exception_info")), "trial_dir": d})
        if copy:
            dst = os.path.join(RUNS, config, tid)
            if os.path.exists(dst):
                shutil.rmtree(dst)
            os.makedirs(dst)
            for rel in ["result.json", "verifier/reward.txt", "verifier/report.json", "verifier/test-stdout.txt",
                        "agent/pi.txt", "agent/pacer.jsonl", "exception.txt"]:
                s = os.path.join(d, rel)
                if os.path.exists(s):
                    os.makedirs(os.path.dirname(os.path.join(dst, rel)), exist_ok=True)
                    shutil.copy(s, os.path.join(dst, rel))
            for s in glob.glob(os.path.join(d, "agent", "pi", "sessions", "*.jsonl")):
                os.makedirs(os.path.join(dst, "agent", "pi", "sessions"), exist_ok=True)
                shutil.copy(s, os.path.join(dst, "agent", "pi", "sessions"))
            for s in glob.glob(os.path.join(d, "agent", "router", "*.receipt.json")):
                os.makedirs(os.path.join(dst, "receipt"), exist_ok=True)
                shutil.copy(s, os.path.join(dst, "receipt", "receipt.json"))
            if config == "Best" and recs:
                os.makedirs(TRACES, exist_ok=True)
                with open(os.path.join(TRACES, f"{tid}.jsonl"), "w") as fo:
                    for x in recs:
                        x["task_id"] = tid  # the plugin does not know Harbor's task id; filled in here
                        if x.get("type") == "decision":
                            x["outcome"] = {"task_passed": ok, "reward": rew}
                        fo.write(json.dumps(x) + "\n")
    in_tok = tok["input"] + tok["cacheRead"] + tok["cacheWrite"]
    per_pass = (lambda c: {k: (v / passed if passed else None) for k, v in c.items()})
    return {
        "config": config, "job": job, "tasks": len(ids), "passed": passed,
        "calls": n_calls, "error_calls": n_err, "subtask_calls": sub_calls,
        "tokens": tok, "cache_hit_rate": (tok["cacheRead"] / in_tok) if in_tok else None,
        "paid_usd_total": tot, "reference_usd_total": ref,
        "paid_usd_per_passed": per_pass(tot), "reference_usd_per_passed": per_pass(ref),
        "median_latency_ms_per_call": statistics.median(lat) if lat else None, "latency_samples": len(lat),
        "wall_clock_s_per_task": {"median": statistics.median(walls) if walls else None, "mean": statistics.mean(walls) if walls else None},
        "switches": switches, "rows": rows,
    }


def fmt_usd(x):
    return "n/a" if x is None else f"${x:.4f}"


def table(S):
    out = ["| Figure | " + " | ".join(s["config"] for s in S) + " |", "|---|" + "---|" * len(S)]
    def row(name, f):
        out.append(f"| {name} | " + " | ".join(f(s) for s in S) + " |")
    row("Tasks passed / held-out", lambda s: f"{s['passed']} / {s['tasks']}")
    for part in ("cached", "uncached", "output"):
        row(f"Cost per passed task, paid: {part} input" if part != "output" else "Cost per passed task, paid: output", lambda s, p=part: fmt_usd(s["paid_usd_per_passed"][p]))
    for part in ("cached", "uncached", "output"):
        row(f"Cost per passed task, reference prices: {part}" , lambda s, p=part: fmt_usd(s["reference_usd_per_passed"][p]))
    row("Total reference cost, all tasks", lambda s: fmt_usd(sum(s["reference_usd_total"].values())))
    row("Cache hit rate (cached / all input tokens)", lambda s: "n/a" if s["cache_hit_rate"] is None else f"{s['cache_hit_rate']*100:.1f}%")
    row("Median latency per LLM call", lambda s: "n/a" if s["median_latency_ms_per_call"] is None else f"{s['median_latency_ms_per_call']/1000:.1f} s (n={s['latency_samples']})")
    row("Wall-clock per task (median / mean)", lambda s: "n/a" if s["wall_clock_s_per_task"]["median"] is None else f"{s['wall_clock_s_per_task']['median']/60:.1f} / {s['wall_clock_s_per_task']['mean']/60:.1f} min")
    row("Switches", lambda s: str(s["switches"]))
    row("LLM calls (errored)", lambda s: f"{s['calls']} ({s['error_calls']})")
    return "\n".join(out)


if __name__ == "__main__":
    ap = argparse.ArgumentParser()
    ap.add_argument("--A"); ap.add_argument("--B"); ap.add_argument("--Best"); ap.add_argument("--copy", action="store_true")
    a = ap.parse_args()
    ids = heldout_ids()
    S = [summarise(c, getattr(a, c), ids, a.copy) for c in ("A", "B", "Best")]
    os.makedirs(RUNS, exist_ok=True)
    json.dump(S, open(os.path.join(RUNS, "summary.json"), "w"), indent=2, default=str)
    print(table(S))
    print()
    for s in S:
        print(f"{s['config']}: " + ", ".join(f"{r['task']}={'PASS' if r.get('passed') else r.get('status', 'fail')}" for r in s["rows"]))
