# PREDICTIONS

For each scenario in my interim Sim Hours submission, the probability (0 to 1) that **my plugin causes it in my own runs this week** (the five held-out tasks, configurations A, B and Best). Committed before the first held-out run; the git history shows the order. Scored in FAILURES.md with a Brier score (Brier 1950).

Model pool: tier 1 Nemotron 3 Ultra via OpenRouter `:free`, tier 2 Gemini 4 Hydrogen via Google AI Studio. Plugin: `plugin/` v1.0.0, policy `policy/policy.json` v1.0.0.

| # | Interim scenario | P | Reasons (features of the plugin as it is at this commit) |
|---|---|---|---|
| 1 | **floor-reads-nothing**: a policy layout change leaves the floor unread, so sensitive paths route with floor 0 | **0.03** | `loadPolicy()` in `plugin/src/policy.ts` throws if `floors` is missing, if any floor lacks an integer `min_tier`, or names a tier that does not exist (unit tests "loader fails loudly…" and "loader refuses a policy without floors"). The policy file is mine and fixed for the week. Not zero: a floor could still be *present but wrong* (for example a prefix that never matches a path the agent touches), which the loader cannot catch. |
| 2 | **spend-without-cache**: usage fields change shape, so cached tokens are logged as 0 and spend is mispriced | **0.30** | I read Pi's normalised `usage` (`input`, `cacheRead`, `cacheWrite`), not raw provider fields; Pi maps Gemini's `cachedContentTokenCount` and OpenRouter's `cached_tokens`. Risk: OpenRouter `:free` upstreams may omit cache fields, and Gemini's implicit cache is best-effort, so a warm prefix can be reported as 0 cached. In my first smoke run (1.6k-token prefix) Gemini reported 0 cached on every call while my estimator assumed a warm cache. "Happens" = a held-out Best call where my estimate assumed a warm cache, the prefix is above the provider's caching minimum, and the reported `cacheRead` is 0 because a field was missing or misread (not because the provider simply did not cache). |
| 3 | **floor-lost-on-429**: during 429s the failover drops a floor task to the lower tier | **0.05** | Failover runs first in `decide()` and the floor is applied last, after failover and the quota cooldown (unit tests "floor holds through a 429 failover" and "quota cooldown … never below a floor"). The only floor tier is the top tier, so a 429 on a floor task retries the same tier rather than falling. Not zero: floors only see paths the session has named, so a sensitive file touched only through an unparsed shell command could be missed. Few held-out tasks are likely to touch `payments/`, `billing/`, `auth/` or `security/` at all. |

How I decide "it happened", from `traces/`:
1. a decision record whose `floor.tier` is 0 while `engine.inputs.paths` contains a path under a floor prefix;
2. a call record with `prompt_tokens` above 4,096, `estimates.cache_warm: true`, and `usage.cacheRead` 0 where the raw provider response (Pi session file) shows cached tokens;
3. a decision record with `rule` starting `failover_` or `quota_cooldown` and `to.tier` below `floor.tier`.
