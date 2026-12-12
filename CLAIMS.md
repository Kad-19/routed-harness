# CLAIMS

Each claim with how confident I am and the file behind it. "High" means I checked it directly in a file named here; "medium" means it is checked only in tests or smoke runs; "low" means it rests on one run or an assumption.

## Results claims

| # | Claim | Confidence | Evidence |
|---|---|---|---|
| R1 | On the 5 held-out tasks, A, B and Best each passed 0 of 5, in both model pools (Kimi K3.1 Pro and Gemini 3.1 Flash-Lite as the strong model). | High | `runs/<pool>/<config>/<task>/verifier/reward.txt`, `runs/<pool>/summary.json` |
| R2 | In the Kimi pool, Best cost $0.80 at reference prices against A's $1.25 (36% less) and took 14.2 min per task against 50.0 (median). | High for these runs; low as a general statement (5 tasks, 1 run, an overloaded endpoint) | `runs/kimi-v1.7.0/summary.json` |
| R3 | Most of that Kimi-pool advantage comes from NVIDIA's free Kimi endpoint being overloaded (146 of A's 224 calls failed, 3 A tasks hit the 50-minute limit) and Best working on Nemotron in the meantime, not from routing saving money on a healthy model. | Medium (an explanation of the figures, not separately measured) | `runs/kimi-v1.7.0/A/<task>/exception.txt`, `traces/kimi-v1.7.0/` (`failover_*` rules); RESULTS.md |
| R4 | In the Flash-Lite pool, routing did not save money: Best $0.2449 against A $0.2160 (+13%), same 0 of 5. | High for these runs | `runs/flashlite-v1.4.0/summary.json` |
| R5 | The main plugin weakness is F2: the "no progress" signal ignores edits made through shell commands, so Best stepped up to the strong model at call 5–8 in all 10 Best runs and mostly stayed there. | High | `rule` fields in `traces/*/`; FAILURES.md F2 |
| R6 | With both tiers on one provider, failover and step-up fought each other: 154 switches in 5 Kimi-pool tasks. | High | `traces/kimi-v1.7.0/`; FAILURES.md F5 |
| R7 | A 429 that Pi does not retry ends the run before the router can fail over (2 Best tasks in each pool). | High | last records in `traces/*/`; FAILURES.md F1 |
| R8 | The switch-cost estimate is unreliable: half the real cost in the Flash-Lite pool, 2.5 times the real cost on successful Kimi calls. | High | `estimate_check` in `traces/*/`; FAILURES.md F3 |
| R9 | No usage field was misread: cached-token counts in my records match Pi's session files, and pinned A shows zero-cache calls too. | Medium (Pi's normalised usage, not raw provider bytes) | `runs/<pool>/<config>/<task>/agent/pi/sessions/*.jsonl`; FAILURES.md F3 |
| R10 | Two held-out tasks have a test that needs the internet, which my container blocked (fusesoc `test_export`, ytmusicapi's live API tests). | High | `runs/*/*/olofk__fusesoc-776_interface/verifier/test-stdout.txt`; RESULTS.md |
| R11 | Brier score over my three predictions: 0.031. Two of the three were never tested (no floor paths in the tasks). | High (arithmetic); the score says little | FAILURES.md |

## Plugin claims

| # | Claim | Confidence | Evidence |
|---|---|---|---|
| C1 | The router decides before every LLM call of a Best session (user, continuation, retry) and before each delegated sub-task. | High for calls; low for sub-tasks (never used on the held-out tasks, KNOWN_GAPS 23) | `plugin/src/index.ts` (`route()`), `plugin/src/subtask.ts`; one `decision` record per call in `traces/flashlite-v1.4.0/` |
| C2 | Floors are applied last, after the engine, step-up/down, cost ceiling, failover and quota cooldown, so nothing routes a floor path below its floor. | High (unit-tested); untested on a real floor task | `plugin/src/policy.ts` `decide()`; `tests/policy.test.ts` (floor tests) |
| C3 | The policy loader refuses a policy without floors, a floor without an integer `min_tier`, or a floor naming a missing tier (the interim's floor-reads-nothing incident). | High | `plugin/src/policy.ts` `loadPolicy()`; `tests/policy.test.ts` |
| C4 | Every switch is priced first: stay vs switch cost for the next call, per-call saving and payback calls, using the warm/cold cache clock and compaction. | High that it is computed and recorded; low that it is accurate (R8) | `plugin/src/economics.ts`; `estimates` and `estimate_check` in `traces/flashlite-v1.4.0/` |
| C5 | The engine is swappable without touching the policy (`rules`, `logit`, via `ROUTER_ENGINE` or `engine` in the policy). | High | `plugin/src/engines/`; unit test "engines share one interface" |
| C6 | A mid-run `pi.setModel` takes effect on the very next request, and without my patch a switch into Gemini 3 mid-turn fails with HTTP 400 "missing thought_signature" because Pi 1.10.0 drops foreign signatures. | High (reproduced) | `tests/setmodel/RESULT.txt`, `plugin/src/gemini-compat.ts` |
| C7 | `/route off` (or `ROUTER_OFF=1`) returns the session to one pinned model with no other change. | Medium (smoke-tested in print mode only) | `plugin/src/index.ts`; KNOWN_GAPS 18 |
| C8 | The plugin loads and writes decision records inside Harbor task containers. | High | `runs/harbor-load-check/` (plugin_loaded record, `harbor: true`) |
| C9 | No Pi source code is in this repository. | High | `plugin/` imports Pi only as a peer dependency; README credits |

## What I do not claim

- That routing pays on Copperline's workload. Nothing here shows it; see MEMO.md.
- That floors hold in real sessions. Only unit tests exercise them (no held-out task touched a floor path).
- That the pass rates mean anything beyond "all three failed these five tasks". See KNOWN_GAPS.md.
