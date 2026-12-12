# Design (routed-harness 1.0.0 on Pi 1.10.0)

## Shape

```
Pi agent loop ──► before every LLM request Pi calls route() on the virtual model router/auto
                    │  extractFeatures(messages)            plugin/src/features.ts   (pure, from the transcript)
                    │  engine.suggest(features) → advice    plugin/src/engines/*     (advice only)
                    │  estimateSwitch(stay vs switch)       plugin/src/economics.ts
                    │  decide(policy, state, features,      plugin/src/policy.ts     (rules; floor applied last)
                    │         advice, estimates)
                    └► returns {physical model, effort, state}; a decision record is opened
provider responds ──► message_end: attach reported usage, latency, cost; write one JSONL line (plugin/src/trace.ts)
```

The plugin uses Pi's **virtual model** API (`pi.registerVirtualModel`, docs/virtual-models.md): Pi calls `route()` before every request made with `router/auto`, including tool follow-ups (`reason: continuation`), retries (`retry`) and requests outside the loop (`direct`, e.g. compaction summaries, which go to tier 1). Router state (tier, effort, calls since switch, switch count, clean turns) is returned with each route and stored by Pi on the session branch, so it survives compaction and follows forks.

## Engines and their interface

`Engine.suggest(features, {currentTier, maxTier}) → {tier, effort, confidence, why}` (`plugin/src/engines/types.ts`). Two engines, neither uses an LLM; both are selected by name (`ROUTER_ENGINE` or the policy's `engine` field) with no policy change:
- **rules**: thresholds on task words, task length, recent failures and progress.
- **logit**: a logistic score over the same features; the weights are hand-set, not fitted (KNOWN_GAPS.md).

The engine's answer is used only when its confidence is at least `engine_min_confidence` (0.6), and it is just one input to `decide()`. Jev was not available to me (no TypeSafe credentials), so no hosted engine is included.

## Levels of routing and what context each receives

| Level | Where | Context the work receives | What it costs |
|---|---|---|---|
| Between LLM calls | `route()` | Pi's full context, unchanged: system prompt, tools, whole history. The plugin does not assemble it. | Staying: the cached prefix at cache-read price. Switching: the whole prefix at the new model's full input price (its cache is cold), and the losses below. |
| Sub-task | tool `delegate_subtask` (`plugin/src/subtask.ts`) | A fresh `pi -p --no-session` process with a written spec only: goal, what the parent already knows, files to start from, done-when. No parent history. | The child's own small prefix (~spec + Pi's system prompt), always cold; output returned to the parent as one tool result. |

## Switch-cost model (`economics.ts`)

For the next call, with prefix P (last reported prompt tokens plus ~chars/4 of messages since), new tokens N, expected output O (mean output so far):
- the current model's cache is **warm** if its last call was within `cache_lifetime_seconds` (300 s, an assumption for both providers) **and no compaction happened since**; cached part C = min(P, that model's last prompt size) if warm, else 0;
- stay = C·cache_read + (P−C)·(input + write premium) + O·output at the current model's reference prices;
- switch = the same at the target model's prices, with C = 0 unless the target answered this prefix within its lifetime;
- payback = (switch − stay) / (per-call saving once both are warm); `null` if it never pays.

Both estimates, cache state, idle time, prefix size and payback are logged in every decision record, and after the call the reported `input / cacheRead / cacheWrite / output` and the estimate's error are logged next to them. Worked example (unit test "switch estimate follows the brief's worked example"): 60k warm prefix, cache read 0.05×, write 1.25×, target at 1/5 price ⇒ stay 3,000 vs switch 15,000 token-equivalents (5×). With our two models (5× input gap, cache read 0.1× and 0.2× of input, no write premium), a warm 40k-token prefix costs 40k×$0.025/M = $0.0010 to stay on Gemini 3.1 Flash-Lite and 40k×$0.05/M = $0.0020 to switch to Nemotron 3.5 Lightning (cold): the step-down makes that call 2× dearer and pays back only over the calls that follow (each then saves (0.025−0.01)×40k/M = $0.0006 in cached input plus the output gap). With policy v1.7.0's pool (Kimi K3.1 Pro, cache read $0.20/M; Nemotron $0.05/M input, $0.01/M cached) the same warm 40k prefix costs $0.0080 to stay on Kimi and $0.0020 to step down cold to Nemotron, while stepping up from a warm Nemotron ($0.0004) to a cold Kimi costs $0.0800, 200 times more for that call. Cold moments (idle > lifetime, after compaction, at a sub-task) make it free. Stepping up from Nemotron to Gemini costs 40k×$0.25/M = $0.010 against 40k×$0.01/M = $0.0004 to stay (25×): the step-up rules accept that price because they fire on evidence the cheap model is failing.

## What each switch loses (recorded in `lost_at_switch` of every switching record)

1. The prompt cache of the old model (the new one starts cold).
2. The old model's thinking blocks: Pi drops thinking from another model when replaying history (pi-ai `api/transform-messages.js`).
3. Gemini thought signatures and provider-specific tool-call ids: Pi strips foreign signatures and renormalises ids for the new provider.

**Finding:** losing (3) breaks Gemini 3: after any switch *into* Gemini mid-turn, Gemini rejects the request with HTTP 400 "Function call is missing a thought_signature". Reproduced in `tests/setmodel/RESULT.txt`. The plugin's only request edit outside a sub-task (`plugin/src/gemini-compat.ts`) adds Google's documented dummy signature `skip_thought_signature_validator` to function-call parts that have none, on Gemini requests only. It is deterministic, so later calls on the same model keep a stable, cacheable prefix. Records that needed it carry `gemini_signature_patch`.

## Compaction

The plugin leaves Pi's compaction alone. On `session_compact` it sets `compactedAt`, so every model's cache counts as cold afterwards (a compaction rewrites the prefix: the summary replaces the history), and it writes a `compaction` record with `cache_reset: true`. A cold cache makes the next switch cheap, so compaction is one of the moments the step-down rule can fire.

## Does a model change take effect at the next LLM call?

Yes, tested two ways. (a) `route()` runs per request by construction, and each decision record's `to.model` matches the `answered_by.model` that the provider reported for that same call. (b) `tests/setmodel/run.sh` calls `pi.setModel()` inside `tool_execution_end`, mid-run, between two requests of the same turn: the very next provider request and response used the new model (`tests/setmodel/RESULT.txt`, Pi 1.10.0, 12 Dec 2026).

## The engineer can see and stop it

One JSONL record per decision (`traces/`), `/route` (the last 5 decisions in plain words), `/route receipt`, a receipt printed at the end of each task (model mix, paid and reference cost, cache hit rate, and the **estimated** cost of the same tokens on configuration A's model), and `/route off` (pins Pi to the strong model).
