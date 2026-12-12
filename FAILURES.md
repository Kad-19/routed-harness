# FAILURES

Every failure of my plugin I found in the held-out runs, from `traces/` (Best's decision records) and `runs/`. Each is matched to the nearest scenario in PREDICTIONS.md, or marked as one I did not predict. Failures of the models themselves (0 of 5 passed in every configuration) are not plugin failures and are in RESULTS.md.

## The failures

### F1. The failover rule never acted on a 429, and two Best tasks ended there
- **What happened.** In copier-2646 (call 21) and hermes-webui-330 (call 17), Gemini answered 429: the free tier's 250,000 input tokens per minute limit. Pi did not retry (`"willRetry":false` in `runs/Best/<task>/agent/pi.txt`) and the agent stopped. My failover rule (policy `failover.on_status: [429, 503]`) only acts when Pi asks the router for the *next* request; there was no next request, so the run ended on the strong tier instead of moving to Nemotron.
- **Evidence.** The last decision record of each task: `stop_reason: "error"`, `error` contains `code: 429`; no record has a rule starting `failover_`.
- **Effect.** 2 of 5 Best tasks ended early. A was hit the same way on 2 tasks (hermes, ytmusicapi), so this did not make Best worse than A, but the router could have saved those runs and did not.
- **Nearest scenario: floor-lost-on-429 (P3).** Same trigger, a 429 during a routed session. The predicted signature (a failover routing a floor task below its floor) did **not** happen: there was no failover and no floor task. This failure is a different one: the failover is unreachable when Pi gives up first. **Not predicted.**
- **Fix I would make.** Treat a non-retried 429 as the router's job: re-issue the turn through `pi.setModel` on the other tier from the `message_end` handler, or raise Pi's retry for quota errors in the adapter.

### F2. The "no progress" signal is blind to shell edits, so Best stayed on the strong tier and cost more than A
- **What happened.** `turnsWithoutProgress` (`plugin/src/features.ts`) counts turns since the last successful `edit` or `write` tool call. The models often changed files through `bash` (sed, heredocs), which does not count. In four tasks the counter reached 8 at call 8 and stepped the session up to Gemini; it then kept rising (to 60 in ytmusicapi), so `step_up_effort(no_progress_turns=…)` fired on most later calls and step-down never qualified (`step_down_blocked`). 115 of 164 Best calls ran on tier 2, 104 of them at high effort.
- **Evidence.** `rule` fields in `traces/*.jsonl`: 5 step-ups at calls 5–8, then long runs of `step_up_effort(no_progress_turns=9…60)`.
- **Effect.** Best cost $0.2449 at reference prices against A's $0.2160, with the same 0 of 5 (RESULTS.md). This is the main reason routing lost money.
- **Nearest scenario: none.** None of my interim scenarios is about a router signal that misreads the session. **Not predicted.**

### F3. The switch-cost estimate assumed a fully warm cache, and was about half the real cost
- **What happened.** For each call the plugin estimates the cost of staying (`estimates.stay_usd`) and later records the real reference cost (`estimate_check`). Over 164 calls the estimates add up to $0.1166 and the real costs to $0.2449; 150 of 164 calls cost more than estimated. Prompt size was estimated well (median real/estimated 1.00), and output was *over*-estimated (800 tokens assumed, 44 median), so the gap comes from the cache: the estimator assumes everything up to the previous prefix is cached when the clock says warm, but the providers cached less (Best's hit rate 69.8%). In 25 of 150 calls above 4,096 prompt tokens where the clock said warm, the provider reported 0 cached tokens.
- **Is it a field misread?** No evidence of that. Pi's session files carry the same `cacheRead` values my records do, and the same pattern appears in A, which the plugin does not touch: 14 of 113 Gemini calls above 4,096 tokens (after the first) reported 0 cached. It is the providers' best-effort caching, not a renamed or dropped field.
- **Nearest scenario: spend-without-cache (P2).** Same symptom (cached tokens lower than the plugin's books say, so spend is mispriced). The committed signature requires the raw provider response to show cached tokens that my record shows as 0. That did **not** happen. Scored as not happened.
- **Effect.** Switch decisions were priced against a too-optimistic "stay" figure. It did not change any decision here (the step-ups bypass the price check by design, and the two step-downs had payback 0), but it would bias step-down decisions on a longer run.

### F4. The receipt's "pinned to A" figure overstated what routing saved
- **What happened.** The five receipts say routing cost $0.2449 against $0.2889 "pinned to A". The real pinned run, A, cost $0.2160. The receipt prices Best's own tokens at Gemini's price; a pinned run takes a different path. The label says ESTIMATE, but an engineer reading the receipt would still think routing saved 15% when it cost 13% more.
- **Nearest scenario: none. Not predicted.**

## Scoring the predictions (Brier score)

Outcome 1 if the committed signature (PREDICTIONS.md, "How I decide it happened") appears in `traces/`, else 0.

| # | Scenario | P | Happened? | (P − outcome)² |
|---|---|---|---|---|
| 1 | floor-reads-nothing | 0.03 | 0: no decision record with `floor.tier` 0 and a floor-prefixed path (no task touched one) | 0.0009 |
| 2 | spend-without-cache | 0.30 | 0: 25 warm-estimate calls with 0 cached, but no field misread (F3) | 0.0900 |
| 3 | floor-lost-on-429 | 0.05 | 0: no `failover_`/`quota_cooldown` rule fired at all (F1) | 0.0025 |

**Brier score = (0.0009 + 0.0900 + 0.0025) / 3 = 0.031.**

What the score hides:
- **P1 and P3 were never tested.** No held-out task touched a floor path, so "did not happen" says nothing about whether floors hold in a real run; only the unit tests do.
- **The failures that did happen (F1, F2, F4) were not in my predictions.** A Brier score over three scenarios cannot count failures I did not name. My interim scenarios were all about the policy file and usage fields breaking; the failures I hit were about the router's own signals and about Pi giving up on a 429 before the router could act.
- P2 was the closest call: the symptom showed up (F3), the predicted cause did not.
