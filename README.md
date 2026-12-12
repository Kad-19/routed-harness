# routed-harness: a readable, switch-off-able model router for Pi

A Pi plugin that decides, before every LLM call and for each delegated sub-task, which model and reasoning effort does the next piece of work. A policy file a non-engineer can read ([POLICY.md](POLICY.md)) makes every decision; two swappable engines only advise; every switch is priced against the warm cache before it happens; every decision is written as one JSONL record; `/route` explains it and `/route off` turns it off.

| | |
|---|---|
| Pi | `@earendil-works/pi-coding-agent` **1.10.0** (pinned) |
| Harbor | **0.28.0** (`pip install harbor==0.28.0`) |
| Agent adapter | Harbor's built-in `pi` agent, subclassed in [`harbor_adapter/routed_pi.py`](harbor_adapter/routed_pi.py): `PinnedPi` (A, B) and `RoutedPi` (Best) |
| Dataset | `swe-rebench/swe-rebench-leaderboard` (Harbor hub), ids in [HELDOUT.md](HELDOUT.md) |
| Models | tier 1 Nemotron 3.5 Lightning (NVIDIA free API), tier 2 Gemini 3.1 Flash-Lite (Google AI Studio free tier) |

## Result in one paragraph

On the 5 held-out tasks A, B and Best each passed 0 of 5. Best cost $0.2449 at reference prices against A's $0.2160 and B's $0.1258 (all paid $0, free tiers), mainly because a progress signal that ignores shell edits kept it on the strong model ([FAILURES.md](FAILURES.md) F2). Full table: [RESULTS.md](RESULTS.md). Recommendation: [MEMO.md](MEMO.md).

## Install the plugin into the pinned Pi (one command)

```bash
npm i -g @earendil-works/pi-coding-agent@1.10.0 && pi install ./plugin
```
(`pi install <path>` registers a local Pi package; `plugin/package.json` declares `pi.extensions`. The policy is read from `policy/policy.json`, or `ROUTER_POLICY=<file>`.) Then:

```bash
export GEMINI_API_KEY=... NVIDIA_API_KEY=...
pi --model router/auto          # routed
/route                          # explain the last 5 decisions in plain words
/route receipt                  # model mix, cost, cache hit rate, pinned-to-A estimate
/route off                      # back to one pinned model (Gemini 3.1 Flash-Lite); /route on to resume
```
Without installing: `pi -e ./plugin --model router/auto`.

## Run a configuration through Harbor on a list of task ids (one command)

```bash
scripts/run_config.sh <A|B|Best> HELDOUT.md jobs/
```
A = Pi pinned to Gemini 3.1 Flash-Lite (strongest in the pool), B = Pi pinned to Nemotron 3.5 Lightning (cheapest), Best = Pi with the plugin and the `rules` engine (`ROUTER_ENGINE=logit` swaps the engine; the policy does not change). All three use the same adapter settings: 60 turns max, the same Pi retry settings, and the same pacer (`harbor_adapter/pacer/`, spaces requests ≥6.5 s apart for free-tier per-minute limits and logs per-call latency). Behind an HTTPS proxy (as in the container these runs were made in) set `HARBOR="python scripts/harbor_proxied.py"`, `PROXY_CA_FILE=<ca bundle>`: Harbor 0.28.0's registry client ignores `HTTPS_PROXY`, and task containers need the proxy (`harbor_adapter/compose-proxy.yaml`).

Then `python3 scripts/aggregate.py --A jobs/A-... --B jobs/B-... --Best jobs/Best-... --copy` copies the run files into `runs/` and the decision records into `traces/`, and prints the RESULTS table.

## Tests

```bash
cd tests && npx tsx --test policy.test.ts        # 19 unit tests: floors, failover, step-up/down, no-switch, estimates
tests/setmodel/run.sh                             # does a mid-run model change hit the next call? (needs GEMINI_API_KEY)
```

## Repository map

| Path | What |
|---|---|
| `plugin/src/index.ts` | Pi entry: virtual model `router/auto`, decision records, `/route`, receipt |
| `plugin/src/policy.ts` | policy loader (fails loudly) and `decide()` (floors last) |
| `plugin/src/engines/` | engine interface, `rules`, `logit` |
| `plugin/src/economics.ts` | stay vs switch estimate |
| `plugin/src/features.ts` | session signals from the transcript |
| `plugin/src/subtask.ts` | `delegate_subtask` tool (second routing level) |
| `plugin/src/gemini-compat.ts` | the one request edit: Gemini 3 thought-signature fix after a switch |
| `policy/policy.json` | the policy (versioned) |
| `harbor_adapter/` | Harbor adapter, pacer, proxy compose overlay |
| `runs/`, `traces/` | Harbor outputs of A, B, Best; Best decision records |
| POLICY, DESIGN, HELDOUT, PREDICTIONS, RESULTS, FAILURES, CLAIMS, KNOWN_GAPS, MEMO | the write-ups |

## Credits and what is mine

- **Pi** (Earendil Works, MIT) is used as a dependency and never copied here. Ideas taken from its docs and examples, with no code copied: the virtual-model router pattern (`examples/extensions/jev-router.ts`, `docs/virtual-models.md`) and spawning `pi --mode json -p --no-session` for a sub-agent (`examples/extensions/subagent`).
- **Harbor** (MIT) is a dependency; `harbor_adapter/routed_pi.py` subclasses its `Pi` agent without copying it.
- **pi-jev-router** was read but not forked.
- **Mine (written for this repository, with an AI coding agent, and checked by me):** everything under `plugin/src/`, `policy/`, `harbor_adapter/`, `scripts/`, `tests/`, and all the write-ups.
