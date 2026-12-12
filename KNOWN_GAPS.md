# Known gaps

Every gap I know of. Where a gap touches a figure in RESULTS.md, it is also stated there.

## Evaluation

1. **Five held-out tasks, one run each.** No repeats, so no confidence interval: a one-task difference between configurations (20 points) is within run-to-run noise. Nothing here can detect a small drop in pass rate.
2. **The model pool changed three times during the day, before the final runs, because of free-tier limits**, all recorded in `policy/policy.json` `change_log`:
   - OpenRouter `:free` allows 50 requests/day per account (the first B run used 45 at 9 calls per task);
   - Gemini 4 Hydrogen's free tier allows 20 requests/day per project (Google's 429 `QuotaFailure`, `quotaValue: "20"`, in `runs/attempts/`);
   - Mistral's API answered HTTP 402 `billing_no_api_budget_configured` for every model on a new free account;
   - Gemini 3.5 Flash returned HTTP 503 "high demand" on about half its calls, each after up to 4.5 minutes.
   The final pool (Nemotron 3.5 Lightning on NVIDIA, Gemini 3.1 Flash-Lite) is not the pool PREDICTIONS.md names. The policy rules did not change.
3. **Earlier held-out attempts exist** (A and B under the old pools, all failed on quota). They are kept in `runs/attempts/` and summarised in RESULTS.md; they are not in the main table because they ran a different pool.
4. **A is "strongest in my pool", not a frontier model.** Gemini 3.1 Flash-Lite is the strongest model I could run at $0 with enough quota and a working endpoint on the day. Savings against it are not savings against what Copperline actually runs.
5. **Turn cap of 60 for every configuration** (Harbor `max_turns`). A first try at 30 turns ended both finished A tasks at the cap (in `runs/attempts/`), so the cap was raised to 60 for all three before the final runs. Some tasks may need more; the cap is the same for A, B and Best.
6. **The pacer adds waiting time** (≥6.5 s between requests, for free-tier per-minute limits; 5 s still hit Gemini's 15 requests/minute limit) in all three configurations. It inflates wall-clock per task; per-call latency is measured from the moment the request is sent, after the wait.
7. **Free endpoints are not the reference prices.** We paid $0. Reference costs use published prices (Google's for Gemini; OpenRouter's paid Nemotron route for NVIDIA's free endpoint), checked 12 Dec 2026. NVIDIA's free endpoint may run a different quantisation or serving stack than a paid one.

## Plugin

8. **The `logit` engine's weights are hand-set, not trained.** It is a second no-LLM engine with a different shape, not a learned router. No tuning runs were made: the engines and thresholds were not tuned on any SWE-rebench task before the held-out runs.
9. **No hosted (LLM) engine.** Jev needs TypeSafe credentials I do not have.
10. **Cache lifetime is assumed (300 s for both providers)**, not read from the provider. Gemini's implicit cache and NVIDIA's caching are best-effort: a warm-by-my-clock cache can still report 0 cached tokens, which shows up as estimate error in the traces.
11. **Prefix estimate between calls is chars/4** for the messages added since the last reported usage.
12. **One request edit outside sub-tasks**: the Gemini 3 thought-signature patch (`plugin/src/gemini-compat.ts`). It only adds a dummy signature to function calls that lack one, on Gemini requests; it is there because without it any switch into Gemini mid-turn fails (tests/setmodel/RESULT.txt).
13. **Floors only see paths the session names**: in the task text, in `read`/`edit`/`write` arguments, or as `dir/file.ext` patterns in shell commands. A sensitive file reached only through, say, `cd auth && cat x` is not seen.
14. **The latency rule needs 3 calls on a tier** before it can fire, and uses the plugin's own timing (route to end of response), which includes any pacer wait; RESULTS.md latency uses the pacer's send-to-end timing.
15. **Sub-task usage is recorded by the child** (its own decision records, `level: "subtask"`), not in Pi's session file, because the child runs with `--no-session`. The aggregate script adds them.
16. **The receipt's "pinned to A" figure is an estimate**: the same token counts priced at A's model. A real pinned run takes a different path: on the held-out runs the receipts' pinned figures add up to $0.2889 while the real A run cost $0.2160 (FAILURES.md F4).
17. **Effort changes**: whether changing reasoning effort keeps the cache on these providers was not measured.
18. **`/route` and the receipt were exercised in print mode and smoke runs**, not in an interactive Copperline session.
19. **"Progress" means a successful `edit`/`write` tool call only.** Edits made through shell commands are not counted, so the step-up rule thinks the agent is stuck (FAILURES.md F2). This is the main reason Best cost more than A.
20. **Failover only acts on the next request.** When Pi gives up on a 429 without retrying, the router never gets to fail over (FAILURES.md F1). 2 Best tasks ended this way.
21. **The stay/switch estimate assumes a fully warm cache** when the clock says warm, and assumes 800 output tokens (median real: 44). Its estimates were about half the real cost over Best's 164 calls (FAILURES.md F3).
22. **`/route` names rules rather than explaining them in prose** (e.g. `step_up(no_progress_turns=8)`), with full model ids.
23. **The sub-task level was never used on the held-out tasks**: neither model called `delegate_subtask` (0 sub-task calls in `runs/summary.json`). It is exercised only in smoke runs.

## Environment

24. Harbor 0.28.0's registry client ignores `HTTPS_PROXY`; I ran it through `scripts/harbor_proxied.py`, which only routes its HTTP client through the proxy. Task containers ran with host networking (`harbor_adapter/compose-proxy.yaml`) so they could reach the proxy. Neither changes what the agent or verifier does.
25. **B and Best were launched together and raced on Harbor's task cache.** B's first launch crashed and was relaunched alone; Best stopped after 3 tasks and was resumed on the same job folder by a second process (`runs/logs/`). Same configuration, two processes. Future runs should stagger launches or pre-warm the task cache.
26. **A ran about 25 minutes before B and Best.** Provider load on free tiers can differ between those times.
27. **One verifier test needs the internet and my container's proxy blocked it.** fusesoc-776 `test_export` downloads a GitHub archive and got `Forbidden` in all three configurations; A passed every other test on that task (RESULTS.md). Run in a normal network, fusesoc could score differently.
