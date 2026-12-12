# FAILURES

Every failure of my plugin I found in the held-out runs of both model pools, from Best's decision records (`traces/kimi-v1.7.0/`, `traces/flashlite-v1.4.0/`) and `runs/`. Each is matched to the nearest scenario in PREDICTIONS.md, or marked as one I did not predict. Failures of the models themselves (0 of 5 passed in every configuration of both pools) are not plugin failures and are in RESULTS.md. F1 to F4 were found in the Flash-Lite pool; F1 and F3 recur in the Kimi pool; F5 is new there.

## The failures

### F1. A 429 that Pi does not retry ends the run before the router can fail over (2 Best tasks in each pool)
- **What happened.** In copier-2646 (call 21) and hermes-webui-330 (call 17), Gemini answered 429: the free tier's 250,000 input tokens per minute limit. Pi did not retry (`"willRetry":false` in `runs/flashlite-v1.4.0/Best/<task>/agent/pi.txt`) and the agent stopped. My failover rule (policy `failover.on_status: [429, 503]`) only acts when Pi asks the router for the *next* request; there was no next request, so the run ended on the strong tier instead of moving to Nemotron.
- **Evidence.** The last decision record of each task: `stop_reason: "error"`, `error` contains `code: 429`; no record has a rule starting `failover_`.
- **Effect.** 2 of 5 Best tasks ended early. A was hit the same way on 2 tasks (hermes, ytmusicapi), so this did not make Best worse than A, but the router could have saved those runs and did not.
- **Kimi pool: it happened again.** NVIDIA answered `429 Too Many Requests` (no quota detail) on the last call of Best's copier and ytmusicapi runs, and both ended there (`traces/kimi-v1.7.0/`). Earlier 429s in the same runs were retried and failed over (19 `failover_429` records), so Pi retries some 429s and not others; when it does not, the router never gets the next call.
- **Nearest scenario: floor-lost-on-429 (P3).** Same trigger, a 429 during a routed session. The predicted signature (a failover routing a floor task below its floor) did **not** happen: there was no failover and no floor task. This failure is a different one: the failover is unreachable when Pi gives up first. **Not predicted.**
- **Fix I would make.** Treat a non-retried 429 as the router's job: re-issue the turn through `pi.setModel` on the other tier from the `message_end` handler, or raise Pi's retry for quota errors in the adapter.

### F2. The "no progress" signal is blind to shell edits, so Best stayed on the strong tier and cost more than A
- **What happened.** `turnsWithoutProgress` (`plugin/src/features.ts`) counts turns since the last successful `edit` or `write` tool call. The models often changed files through `bash` (sed, heredocs), which does not count. In four tasks the counter reached 8 at call 8 and stepped the session up to Gemini; it then kept rising (to 60 in ytmusicapi), so `step_up_effort(no_progress_turns=…)` fired on most later calls and step-down never qualified (`step_down_blocked`). 115 of 164 Best calls ran on tier 2, 104 of them at high effort.
- **Evidence.** `rule` fields in `traces/flashlite-v1.4.0/*.jsonl`: 5 step-ups at calls 5–8, then long runs of `step_up_effort(no_progress_turns=9…60)`.
- **Effect.** Best cost $0.2449 at reference prices against A's $0.2160, with the same 0 of 5 (RESULTS.md). This is the main reason routing lost money.
- **Kimi pool: same signal.** All 5 Best runs stepped up to Kimi on `step_up(no_progress_turns=8)` and the counter kept climbing (79 step-ups, 50 `step_up_effort`), which also drove F5.
- **Nearest scenario: none.** None of my interim scenarios is about a router signal that misreads the session. **Not predicted.**

### F3. The switch-cost estimate was badly off in both pools
- **What happened.** For each call the plugin estimates the cost of staying (`estimates.stay_usd`) and later records the real reference cost (`estimate_check`). Over 164 calls the estimates add up to $0.1166 and the real costs to $0.2449; 150 of 164 calls cost more than estimated. Prompt size was estimated well (median real/estimated 1.00), and output was *over*-estimated (the estimate uses the task's mean output so far, 800 before the first reply: median 98.5 tokens expected against 44 real), so the gap comes from the cache: the estimator assumes everything up to the previous prefix is cached when the clock says warm, but the providers cached less (Best's hit rate 69.8%). In 25 of 150 calls above 4,096 prompt tokens where the clock said warm, the provider reported 0 cached tokens.
- **Is it a field misread?** No evidence of that. Pi's session files carry the same `cacheRead` values my records do, and the same pattern appears in A, which the plugin does not touch: 14 of 113 Gemini calls above 4,096 tokens (after the first) reported 0 cached. It is the providers' best-effort caching, not a renamed or dropped field.
- **Nearest scenario: spend-without-cache (P2).** Same symptom (cached tokens lower than the plugin's books say, so spend is mispriced). The committed signature requires the raw provider response to show cached tokens that my record shows as 0. That did **not** happen. Scored as not happened.
- **Kimi pool: wrong the other way.** There the estimates added up to $4.80 against a real $0.80. $2.81 of the estimate was for 78 calls that failed (503/429) and cost nothing, and on the 180 calls that succeeded the estimate was $1.99 against $0.80. Part of that is output (median 155 tokens expected against 104 real, at Kimi's $10 per million); I have not broken down the rest. So the estimator is unreliable in both directions: too low when the cache is weaker than assumed, too high when output is short or calls fail.
- **Effect.** Switch decisions were priced against a too-optimistic "stay" figure. It did not change any decision here (the step-ups bypass the price check by design, and the two step-downs had payback 0), but it would bias step-down decisions on a longer run.

### F4. The receipt's "pinned to A" figure overstated what routing saved
- **What happened.** The five receipts say routing cost $0.2449 against $0.2889 "pinned to A". The real pinned run, A, cost $0.2160. The receipt prices Best's own tokens at Gemini's price; a pinned run takes a different path. The label says ESTIMATE, but an engineer reading the receipt would still think routing saved 15% when it cost 13% more.
- **Kimi pool: again.** The receipts' pinned-to-A figures add up to $2.32; the real A run cost $1.25. The receipt said routing saved 66% when the real saving was 36%.
- **Nearest scenario: none. Not predicted.**

### F5. With both tiers on one provider, failover and step-up fought each other (Kimi pool)
- **What happened.** When Kimi answered 503 or 429, the failover rule moved the next call to Nemotron, as designed. On the call after that, the step-up rule (the agent still looked stuck, F2) moved straight back to Kimi. The plugin's cooldown is kept per **provider** (`cooldownUntil[provider]` in `plugin/src/index.ts`), and both tiers are on NVIDIA, so the cooldown either blocks both tiers or neither and cannot say "Kimi is overloaded, Nemotron is fine". Result: 154 switches in 5 tasks (79 `step_up`, 56 `failover_503`, 19 `failover_429`), against the policy's limit of 6 per task, because failover and step-up bypass the no-switch rule by design.
- **Evidence.** `traces/kimi-v1.7.0/copier-org__copier-2646.jsonl`, calls 11–24: `failover_503` (2→1), then `step_up` (1→2), repeated, with `providers_cooling_down: ["nvidia"]` on every record.
- **Effect.** Each switch starts the other model's cache cold and throws away Kimi's reasoning (`lost_at_switch`). It also helped: Best kept working on Nemotron while A waited on Kimi retries, and finished tasks 3 times faster at 36% lower cost (RESULTS.md). I cannot separate the two effects with these runs.
- **Nearest scenario: floor-lost-on-429 (P3)**, same trigger (provider errors during a routed session). The predicted signature (a failover below a floor) did **not** happen: no task touched a floor path. **Not predicted.**
- **Fix I would make.** Key the cooldown by model, not provider, and let the cooldown block step-up into a tier that just failed.

## Scoring the predictions (Brier score)

Outcome 1 if the committed signature (PREDICTIONS.md, "How I decide it happened") appears in `traces/flashlite-v1.4.0/`, else 0.

| # | Scenario | P | Happened? | (P − outcome)² |
|---|---|---|---|---|
| 1 | floor-reads-nothing | 0.03 | 0: no decision record with `floor.tier` 0 and a floor-prefixed path (no task touched one) | 0.0009 |
| 2 | spend-without-cache | 0.30 | 0: 25 (Flash-Lite pool) and 20 (Kimi pool) warm-estimate calls with 0 cached, but no field misread (F3) | 0.0900 |
| 3 | floor-lost-on-429 | 0.05 | 0: no failover in the Flash-Lite pool (F1); 75 failovers in the Kimi pool, none on a floor task (F5) | 0.0025 |

**Brier score = (0.0009 + 0.0900 + 0.0025) / 3 = 0.031.**

What the score hides:
- **P1 and P3 were never tested.** No held-out task touched a floor path, so "did not happen" says nothing about whether floors hold in a real run; only the unit tests do.
- **The failures that did happen (F1, F2, F4, F5) were not in my predictions.** A Brier score over three scenarios cannot count failures I did not name. My interim scenarios were all about the policy file and usage fields breaking; the failures I hit were about the router's own signals and about Pi giving up on a 429 before the router could act.
- P2 was the closest call: the symptom showed up (F3), the predicted cause did not.
