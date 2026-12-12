# CLAIMS

Each claim with how confident I am and the file behind it. "High" means I checked it directly in a file named here; "medium" means it is checked only in tests or smoke runs; "low" means it rests on one run or an assumption.

## Results claims

| # | Claim | Confidence | Evidence |
|---|---|---|---|
| R1 | On the 5 held-out tasks, A, B and Best each passed 0 of 5. | High | `runs/<config>/<task>/verifier/reward.txt`, `runs/summary.json` |
| R2 | Routing did not save money: Best cost $0.2449 at reference prices against A's $0.2160 (+13%) and B's $0.1258. All three paid $0. | High for these runs; low as a general statement (5 tasks, 1 run each) | `runs/summary.json`, RESULTS.md |
| R3 | The main cause is F2: the "no progress" signal ignores edits made through shell commands, so Best stepped up early and stayed on the strong model for 70% of its calls. | High that it happened (rules in traces); medium that fixing it would make Best cheaper than A | `traces/*.jsonl` (`rule`), FAILURES.md F2 |
| R4 | Best had the lowest median per-call latency (1.0 s, against A 1.5 s and B 2.3 s). | High for these runs | `runs/<config>/<task>/agent/pacer.jsonl`, `runs/summary.json` |
| R5 | The router's failover never acted on a 429: Pi ended 2 Best tasks on Gemini's input-tokens-per-minute limit without another request. | High | last records of `traces/copier-org__copier-2646.jsonl`, `traces/nesquena__hermes-webui-330_interface.jsonl`; FAILURES.md F1 |
| R6 | The switch-cost estimate was about half the real cost ($0.1166 estimated against $0.2449 real over 164 calls), because it assumes a fully warm cache. | High | `estimate_check` in `traces/`; FAILURES.md F3 |
| R7 | No usage field was misread: cached-token counts in my records match Pi's session files, and pinned A shows the same zero-cache calls. | Medium (Pi's normalised usage, not the raw provider bytes) | `runs/<config>/<task>/agent/pi/sessions/*.jsonl`, FAILURES.md F3 |
| R8 | Brier score over my three predictions: 0.031. Two of the three were never tested (no floor paths in the tasks). | High (arithmetic); the score says little | FAILURES.md |

## Plugin claims

| # | Claim | Confidence | Evidence |
|---|---|---|---|
| C1 | The router decides before every LLM call of a Best session (user, continuation, retry) and before each delegated sub-task. | High for calls; low for sub-tasks (never used on the held-out tasks, KNOWN_GAPS 23) | `plugin/src/index.ts` (`route()`), `plugin/src/subtask.ts`; one `decision` record per call in `traces/` |
| C2 | Floors are applied last, after the engine, step-up/down, cost ceiling, failover and quota cooldown, so nothing routes a floor path below its floor. | High (unit-tested); untested on a real floor task | `plugin/src/policy.ts` `decide()`; `tests/policy.test.ts` (floor tests) |
| C3 | The policy loader refuses a policy without floors, a floor without an integer `min_tier`, or a floor naming a missing tier (the interim's floor-reads-nothing incident). | High | `plugin/src/policy.ts` `loadPolicy()`; `tests/policy.test.ts` |
| C4 | Every switch is priced first: stay vs switch cost for the next call, per-call saving and payback calls, using the warm/cold cache clock and compaction. | High that it is computed and recorded; low that it is accurate (R6) | `plugin/src/economics.ts`; `estimates` and `estimate_check` in `traces/` |
| C5 | The engine is swappable without touching the policy (`rules`, `logit`, via `ROUTER_ENGINE` or `engine` in the policy). | High | `plugin/src/engines/`; unit test "engines share one interface" |
| C6 | A mid-run `pi.setModel` takes effect on the very next request, and without my patch a switch into Gemini 3 mid-turn fails with HTTP 400 "missing thought_signature" because Pi 1.10.0 drops foreign signatures. | High (reproduced) | `tests/setmodel/RESULT.txt`, `plugin/src/gemini-compat.ts` |
| C7 | `/route off` (or `ROUTER_OFF=1`) returns the session to one pinned model with no other change. | Medium (smoke-tested in print mode only) | `plugin/src/index.ts`; KNOWN_GAPS 18 |
| C8 | The plugin loads and writes decision records inside Harbor task containers. | High | `runs/harbor-load-check/` (plugin_loaded record, `harbor: true`) |
| C9 | No Pi source code is in this repository. | High | `plugin/` imports Pi only as a peer dependency; README credits |

## What I do not claim

- That routing pays on Copperline's workload. Nothing here shows it; see MEMO.md.
- That floors hold in real sessions. Only unit tests exercise them (no held-out task touched a floor path).
- That the pass rates mean anything beyond "all three failed these five tasks". See KNOWN_GAPS.md.
