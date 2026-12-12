# MEMO

**To:** VP Engineering, Copperline
**From:** Kidus (routed-harness, TRP2 Week 1)
**Date:** 12 December 2026
**Re:** Should we route our coding agent between a cheap and a strong model?

## Recommendation

**Do not turn routing on by default yet.** On my test it cost more than staying on the strong model and solved nothing more. Keep the plugin installed but switched off (`/route off` or `ROUTER_OFF=1`), fix the two problems below, and re-test on 20 or more of our own tasks before deciding.

## What routing saved and what it cost

I ran the same coding agent (Pi 1.10.0) three ways on five held-out SWE-rebench tasks: pinned to the stronger model (A, Gemini 3.1 Flash-Lite), pinned to the cheaper one (B, Nemotron 3.5 Lightning), and routed by my plugin (Best).

| | Strong only (A) | Cheap only (B) | Routed (Best) |
|---|---|---|---|
| Tasks solved | 0 of 5 | 0 of 5 | 0 of 5 |
| Cost at list prices, 5 tasks | $0.22 | $0.13 | $0.24 |
| Time per task (median) | 2.5 min | 6.7 min | 3.0 min |

- **Routing saved nothing.** It cost 13% more than the strong model alone, because it moved to the strong model early and stayed there for 70% of its calls, often at higher reasoning effort. The cause is a signal of mine that does not see file edits made through shell commands, so it kept thinking the agent was stuck.
- **It cost a little time**: 3.0 against 2.5 minutes per task.
- **What it did well**: every decision is written down with its reason and its price, and no protected area (payments, billing, auth, security) was ever routed below the strong model. Those rules held in tests; none of the five tasks touched those folders, so they were not tested in a real run.
- All of this was on free tiers ($0 paid). The free tiers also ended four of the fifteen runs early on rate limits, two of them routed. The router was supposed to fall back to the other model when that happens, and did not get the chance.
- Five tasks is a small test. A one-task difference would be noise. The result is "no evidence routing helps", not "routing can never help".

## What an engineer sees

- Nothing changes in how they work: they pick the model `router/auto`.
- `/route` lists the last five decisions with the rule that fired and the price it weighed, for example "#8 switched from Nemotron to Gemini because step_up(no_progress_turns=8) … stay $0.00057 vs switch $0.00784" (model names shortened here). It names the rule rather than explaining it in prose; that is readable for an engineer, less so for a manager.
- At the end of a session a short receipt shows which models answered, the cost and the cache hit rate. One caution: its "cost if pinned to the strong model" line is an estimate and on my runs it made routing look 15% cheaper when it was 13% dearer. I would remove that line before rollout.
- The rules are in one readable file (POLICY.md explains it); changing a floor or a threshold needs no code.

## How to turn it off

- In a session: type `/route off`. The agent returns to the strong model at once; `/route on` resumes.
- For everyone: set `"routing_enabled": false` in `policy/policy.json`, or `ROUTER_OFF=1` in the environment.
- To remove it completely: `pi remove ./plugin` (or start Pi without `--model router/auto`).

## What I would do next (one to two days)

1. Count shell edits as progress, so the router stops stepping up when the agent is working.
2. Let the router take over when the provider rate-limits and Pi gives up.
3. Re-run on 20+ Copperline tasks, three runs each, with our real paid models, and decide on those figures.
