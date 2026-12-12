# routed-harness: a readable, switch-off-able model router for Pi

A Pi plugin that decides, before every LLM call and for each delegated sub-task, which model and reasoning effort does the next piece of work. A policy file a non-engineer can read ([POLICY.md](POLICY.md)) makes every decision; two swappable engines only advise; every switch is priced against the warm cache before it happens; every decision is written as one JSONL record; `/route` explains it and `/route off` turns it off.

| | |
|---|---|
| Pi | `@earendil-works/pi-coding-agent` **1.10.0** (pinned) |
| Harbor | **0.28.0** (`pip install harbor==0.28.0`) |
| Agent adapter | Harbor's built-in `pi` agent, subclassed in [`harbor_adapter/routed_pi.py`](harbor_adapter/routed_pi.py): `PinnedPi` (A, B) and `RoutedPi` (Best) |
| Dataset | `swe-rebench/swe-rebench-leaderboard` (Harbor hub), ids in [HELDOUT.md](HELDOUT.md) |
| Models (policy v1.7.0) | tier 1 Nemotron 3.5 Lightning, tier 2 Kimi K3.1 Pro, both on NVIDIA's free API. Also reported: policy v1.4.0 with Gemini 3.1 Flash-Lite as tier 2 |

## Result in one paragraph

On the 5 held-out tasks A, B and Best each passed 0 of 5, with either strong model. With Kimi K3.1 Pro as the strong model (policy v1.7.0), Best cost $0.80 at reference prices against A's $1.25 and B's $0.13, and was 3 times faster than A, mostly because NVIDIA's free Kimi endpoint was overloaded and Best kept working on the cheap model meanwhile. With Gemini 3.1 Flash-Lite (v1.4.0), Best cost 13% more than A. All paid $0. Full tables: [RESULTS.md](RESULTS.md). Plugin failures: [FAILURES.md](FAILURES.md). Recommendation: [MEMO.md](MEMO.md).

## Install the plugin into the pinned Pi (one command)

```bash
npm i -g @earendil-works/pi-coding-agent@1.10.0 && pi install ./plugin
```
(`pi install <path>` registers a local Pi package; `plugin/package.json` declares `pi.extensions`. The policy is read from `policy/policy.json`, or `ROUTER_POLICY=<file>`.) Then:

```bash
export NVIDIA_API_KEY=...         # (GEMINI_API_KEY too for policy v1.4.0)
pi --model router/auto          # routed
/route                          # explain the last 5 decisions in plain words
/route receipt                  # model mix, cost, cache hit rate, pinned-to-A estimate
/route off                      # back to one pinned model (Kimi K3.1 Pro); /route on to resume
```
Without installing: `pi -e ./plugin --model router/auto`.

## Run a configuration through Harbor on a list of task ids (one command)

```bash
scripts/run_config.sh <A|B|Best> HELDOUT.md jobs/
```
A = Pi pinned to Kimi K3.1 Pro (strongest in the pool), B = Pi pinned to Nemotron 3.5 Lightning (cheapest), Best = Pi with the plugin and the `rules` engine (`ROUTER_ENGINE=logit` swaps the engine; the policy does not change). All three use the same adapter settings: 60 turns max, the same Pi retry settings, and the same pacer (`harbor_adapter/pacer/`, spaces requests ≥6.5 s apart for free-tier per-minute limits and logs per-call latency). Behind an HTTPS proxy (as in the container these runs were made in) set `HARBOR="python scripts/harbor_proxied.py"`, `PROXY_CA_FILE=<ca bundle>`: Harbor 0.28.0's registry client ignores `HTTPS_PROXY`, and task containers need the proxy (`harbor_adapter/compose-proxy.yaml`).

Then `AGG_OUT=<pool> python3 scripts/aggregate.py --A jobs/A-... --B jobs/B-... --Best jobs/Best-... --copy` copies the run files into `runs/<pool>/` and the decision records into `traces/<pool>/`, and prints the RESULTS table (`AGG_POLICY=policy/history/policy-1.4.0.json` for the older pool's prices).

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
| `runs/<pool>/`, `traces/<pool>/` | Harbor outputs of A, B, Best per model pool (`kimi-v1.7.0`, `flashlite-v1.4.0`); Best decision records. `runs/attempts/`: stopped or superseded runs |
| POLICY, DESIGN, HELDOUT, PREDICTIONS, RESULTS, FAILURES, CLAIMS, KNOWN_GAPS, MEMO | the write-ups |

## Credits and what is mine

- **Pi** (Earendil Works, MIT) is used as a dependency and never copied here. Ideas taken from its docs and examples, with no code copied: the virtual-model router pattern (`examples/extensions/jev-router.ts`, `docs/virtual-models.md`) and spawning `pi --mode json -p --no-session` for a sub-agent (`examples/extensions/subagent`).
- **Harbor** (MIT) is a dependency; `harbor_adapter/routed_pi.py` subclasses its `Pi` agent without copying it.
- **pi-jev-router** was read but not forked.
- **Mine (written for this repository, with an AI coding agent, and checked by me):** everything under `plugin/src/`, `policy/`, `harbor_adapter/`, `scripts/`, `tests/`, and all the write-ups.
