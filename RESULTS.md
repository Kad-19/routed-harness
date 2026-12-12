# RESULTS

Every figure below comes from the Harbor run files in `runs/` (copied from the job folders by `scripts/aggregate.py`, which also writes `runs/summary.json`). Nothing is estimated unless the row says so.

- **A** = Pi 1.10.0 pinned to Gemini 3.1 Flash-Lite (the strongest model in my $0 pool). Job `A-20261212T103803`.
- **B** = Pi 1.10.0 pinned to Nemotron 3.5 Lightning on NVIDIA's free API (the cheapest). Job `B-20261212T110448`.
- **Best** = Pi 1.10.0 with my plugin (`router/auto`, policy v1.4.0, `rules` engine). Job `Best-20261212T110311`.
- Same adapter for all three: Harbor 0.28.0, `swe-rebench/swe-rebench-leaderboard`, the 5 ids in HELDOUT.md, 60 turns max, same Pi retry settings, same pacer (≥6.5 s between requests). One run per task.

## The table

| Figure | A | B | Best |
|---|---|---|---|
| Tasks passed / held-out | **0 / 5** | **0 / 5** | **0 / 5** |
| Cost per passed task at prices paid (cached / uncached / output) | n/a: nothing passed (paid $0 in total) | n/a (paid $0) | n/a (paid $0) |
| Cost per passed task at reference prices (cached / uncached / output) | n/a: nothing passed | n/a | n/a |
| Total reference cost, all 5 tasks (cached / uncached / output) | $0.2160 ($0.0380 / $0.1399 / $0.0381) | $0.1258 ($0.0872 / $0.0228 / $0.0158) | $0.2449 ($0.0441 / $0.1836 / $0.0172) |
| Cache hit rate (cached ÷ all input tokens) | 73.1% | 95.0% | 69.8% |
| Median latency per LLM call (send to end, pacer log) | 1.5 s (n=127) | 2.3 s (n=265) | 1.0 s (n=161) |
| Wall-clock per task, median / mean | 2.5 / 2.8 min | 6.7 / 7.2 min | 3.0 / 3.6 min |
| Number of switches | 0 | 0 | 9 |
| LLM calls (errored) | 129 (2) | 268 (1) | 164 (2) |

Prices paid were $0 for every call (both providers' free tiers). Reference prices (USD per million tokens, checked 12 Dec 2026, in `policy/policy.json`): Gemini 3.1 Flash-Lite $0.25 input / $0.025 cached / $1.50 output; Nemotron 3.5 Lightning $0.05 / $0.01 / $0.16 (OpenRouter's paid route, used as the reference for NVIDIA's free endpoint). Because no task passed, "cost per passed task" is undefined for every configuration; the total cost row is given instead so the configurations can still be compared.

## Where Best did worse than A

- **Best cost more than A: $0.2449 against $0.2160 at reference prices (+13%), for the same 0 of 5.** Routing did not save money on these tasks. The plugin moved 115 of Best's 164 calls (70%) to A's model, 104 of them at raised ("high") reasoning effort, and with a lower cache hit rate its uncached input cost ($0.1836) was higher than A's ($0.1399). Best averaged 17.3k input tokens per call against A's 16.1k.
- **Lower cache hit rate**: 69.8% against 73.1%. Each switch starts the other provider's cache cold.
- **Slower per task**: 3.0 min median against 2.5 min.
- **Same pass rate (0/5)**: there is no quality gain to set against the extra cost.
- The only figure where Best looks better than A is median per-call latency (1.0 s against 1.5 s), because 30% of its calls went to the faster cheap model.

Against B, Best cost about twice as much ($0.2449 against $0.1258) and also passed nothing. B was the cheapest configuration but the slowest: it used every call it could (two tasks ended at the 60-turn cap) and took 6.7 min per task.

## Per task

| Task | A: calls / min, how it ended | B: calls / min, how it ended | Best: calls / min (switches), how it ended |
|---|---|---|---|
| nesquena__hermes-webui-330_interface | 12 / 1.2, Gemini 429 | 43 / 6.7, agent stopped | 18 / 1.9 (1), Gemini 429 |
| pyinfra-dev__pyinfra-1679_interface | 9 / 1.0, agent stopped | 51 / 5.6, agent stopped | 28 / 3.0 (1), agent stopped |
| copier-org__copier-2646 | 42 / 4.6, agent stopped | 61 / 7.7, turn cap | 22 / 2.4 (1), Gemini 429 |
| olofk__fusesoc-776_interface | 23 / 2.5, agent stopped | 52 / 5.8, agent stopped | 35 / 3.8 (5), agent stopped |
| sigma67__ytmusicapi-909_interface | 43 / 4.6, Gemini 429 | 61 / 10.3, turn cap | 61 / 6.8 (1), turn cap |

"Gemini 429" = Google's free-tier limit on input tokens per minute (250,000 for gemini-3.1-flash-lite, in the error text in `runs/<config>/<task>/agent/pi.txt`); Pi did not retry it and the run ended there. It ended 2 A tasks and 2 Best tasks. "Turn cap" = the 60-turn `max_turns`. Every reward is in `runs/<config>/<task>/verifier/reward.txt`.

## A test that failed because of my container, not the agent

In fusesoc-776, A's patch passed 14 of the 15 tests. The one that failed, `test_export`, has to download `https://github.com/bmartini/verilog-arbiter/archive/<sha>.tar.gz` and got `Forbidden` (`runs/A/olofk__fusesoc-776_interface/verifier/test-stdout.txt`). My container's network proxy refused that download, and B and Best fail the same test the same way. In a normal network A might have passed fusesoc. I did not count it as a pass, because the verifier says FAILED. The other four tasks failed on the agents' own code: tests for the new behaviour fail, or in ytmusicapi a name the tests import was never added.

## What Best's router did (from `traces/`)

- 164 decision records, one per call. 49 calls on tier 1 (Nemotron), 115 on tier 2 (Gemini).
- In all 5 tasks the router started on tier 1 and stepped up to tier 2 early: at call 8 in four tasks, because 8 turns had passed without a successful `edit`/`write`, and at call 5 in pyinfra, because of 2 failed commands. After that it mostly stayed on tier 2: the "no progress" counter kept rising because the agent edited through shell commands, which my progress signal does not count (FAILURES.md F2).
- It stepped back down only in fusesoc (twice, each time stepping up again later): 5 switches there, 1 in every other task.
- No floor path was touched by any task (no `payments/`, `billing/`, `auth/` or `security/`), so floors never fired.
- The failover rule never fired, although two Best tasks hit a 429: Pi ended the run on the 429 without asking the router again (FAILURES.md F1).
- The receipts' "pinned to A" figures add up to $0.2889 (ESTIMATE: Best's own tokens priced at Gemini). The real pinned run, A, cost $0.2160. The receipt flattered routing by comparing against a run that never happened; the real comparison is the table above.

## How these runs were made (things that affect the figures)

- **Earlier attempts** under older pools (Gemini 4 Hydrogen, Nemotron Ultra on OpenRouter, Gemini 3.5 Flash) all failed on free-tier quotas or 503s. They are kept in `runs/attempts/` and are not in the table, because they used a different pool. See KNOWN_GAPS.md 2–3.
- **B's first launch crashed** when B and Best were started at the same moment and raced on Harbor's task cache (`runs/logs/B-firstlaunch-cache-race.log`). B was relaunched on its own; the table uses that complete run.
- **Best ran in two processes on one job folder**: the race left one cached task without its `instruction.md`, so Best stopped after 3 tasks (`runs/logs/Best-part1-crash.log`). The bad cache entry was moved aside and the same job was resumed with `harbor jobs resume` (one resume attempt failed on a missing `PYTHONPATH`, `runs/logs/Best-resume-try1.log`). The last 2 Best tasks (ytmusicapi, hermes) come from the resumed process, with the same configuration.
- A ran at 10:38 UTC, B and Best from 11:03 UTC, on the same day. Free-tier load on the providers may differ between those times.
- 5 tasks, 1 run each: a one-task difference would be within noise. Here all three configurations scored the same, 0 of 5.
