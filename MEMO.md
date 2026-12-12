# MEMO

**To:** VP Engineering, Copperline
**From:** Kidus (routed-harness, TRP2 Week 1)
**Date:** 12 December 2026
**Re:** Should we route our coding agent between a cheap and a strong model?

## Recommendation

**Do not turn routing on by default yet.** In my tests it never solved a task the strong model alone could not (nothing passed in any setup), and the only time it was cheaper and faster was when the strong model's server was overloaded. Keep the plugin installed but switched off (`/route off` or `ROUTER_OFF=1`), fix the three problems below, and re-test on 20 or more of our own tasks, with our paid models, before deciding.

## What routing saved and what it cost

I ran the same coding agent (Pi 1.10.0) three ways on five held-out SWE-rebench tasks: pinned to a strong model (A), pinned to a cheap one (B), and routed by my plugin (Best). I did it with two strong models, because free-tier limits ruled out the one I wanted.

| | Strong only (A) | Cheap only (B) | Routed (Best) |
|---|---|---|---|
| **Strong = Kimi K3.1 Pro:** tasks solved | 0 of 5 | 0 of 5 | 0 of 5 |
| Cost at list prices, 5 tasks | $1.25 | $0.13 | $0.80 |
| Time per task (median) | 50 min | 7 min | 14 min |
| **Strong = Gemini 3.1 Flash-Lite:** tasks solved | 0 of 5 | 0 of 5 | 0 of 5 |
| Cost at list prices, 5 tasks | $0.22 | $0.13 | $0.24 |
| Time per task (median) | 2.5 min | 7 min | 3 min |

- **With Kimi, routing was 36% cheaper and 3 times faster than the strong model alone.** But Kimi's free server was overloaded: two in three of its calls failed and three tasks ran out of time. The router kept working on the cheap model while Kimi was down. That is a real benefit (it rides out an outage), not proof that routing saves money on a healthy model.
- **With Flash-Lite, routing cost 13% more** than the strong model alone, because it moved to the strong model early and stayed there.
- **The cheap model alone was always cheapest**, and it solved as many tasks as anything else: none. These five tasks were too hard for every model I could run for free.
- Every decision is written down with its reason and its price, and the protected areas (payments, billing, auth, security) can never be routed below the strong model. Those rules held in tests; none of the five tasks touched those folders.
- Five tasks is a small test. The result is "no evidence routing helps", not "routing can never help".

## What an engineer sees

- Nothing changes in how they work: they pick the model `router/auto`.
- `/route` lists the last five decisions with the rule that fired and the price it weighed, for example "#8 switched from Nemotron to Kimi because step_up(no_progress_turns=8)". It names rules rather than explaining them, which suits engineers more than managers.
- A short receipt at the end of a session shows which models answered, the cost and the cache hit rate. Its "cost if pinned to the strong model" line is an estimate, and it overstated the saving both times (66% claimed against 36% real with Kimi). I would remove that line before rollout.
- The rules are in one readable file (POLICY.md explains it). Changing a threshold needs no code.

## How to turn it off

- In a session: type `/route off`. The agent goes back to the strong model at once; `/route on` resumes.
- For everyone: set `"routing_enabled": false` in `policy/policy.json`, or `ROUTER_OFF=1` in the environment.
- To remove it completely: `pi remove ./plugin` (or start Pi without `--model router/auto`).

## What I would fix next (one to two days)

1. Count file edits made through shell commands as progress, so the router stops jumping to the strong model when the agent is working.
2. When one model is down, keep away from it for a while: today it bounced between the two models 154 times in five tasks.
3. Let the router take over when the provider rate-limits and the agent gives up.

Then re-run on 20+ Copperline tasks, three runs each, with our real paid models, and decide on those figures.
