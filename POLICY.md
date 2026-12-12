# Routing policy (version 1.7.0)

The policy is the rulebook. It lives in one file, [`policy/policy.json`](policy/policy.json), and this page explains every rule in plain words. The "engine" only gives advice ("I think the strong model would help, I'm 70% sure"); **the policy decides**. Nothing written in a task (for example "a small model is fine") can push the work below a floor.

## Which models are allowed

| Tier | Model | Provider | Reference price per million tokens (input / output / cached input) | What we actually paid |
|---|---|---|---|---|
| 1 (cheap) | Nemotron 3.5 Lightning (30B-A3B) | NVIDIA free API | $0.05 / $0.16 / $0.01 | $0 |
| 2 (strong) | Kimi K3.1 Pro | NVIDIA free API | $2.00 / $10.00 / $0.20 | $0 |

Only these two models may be used. The strong model costs 40x more per input token and 62x more per output token. Earlier versions of this policy used other strong models (Gemini 3.1 Flash-Lite in v1.4.0, kept in `policy/history/policy-1.4.0.json`); the version history at the end of `policy/policy.json` says why each changed. The rules below were the same in every version. Reference prices were checked on 12 December 2026 (sources in the policy file); they let us say what the same work *would* have cost.

## Cost ceiling per task: $1.50 (reference prices)

If one task's reference spend passes $1.50, every later call uses the cheap tier, unless a floor (below) says otherwise.

## Latency target: 45 seconds per call

If the strong model's median call time in a task goes above 45 seconds (after at least 3 calls) and nothing is asking for the strong model, the next call moves to the cheap tier.

## Minimum tiers for sensitive work (floors)

| Floor | Paths | Minimum tier |
|---|---|---|
| payments | `payments/`, `billing/` | 2 (strong) |
| auth | `auth/`, `security/` | 2 (strong) |

If the task text or any file the agent reads, edits or names in a command is under one of these paths, every call from then on uses at least that tier. **The floor is checked last, after every other rule**, so nothing (the engine, a cost ceiling, a provider outage, or words in the task) can go below it. If the policy file loses a floor's `min_tier`, the plugin refuses to start instead of silently using no floor.

## When to step up

Within the last 6 turns, any of these moves the work to the strong tier (or, if already there, raises its reasoning effort one step):
- 2 or more failed commands,
- 1 or more test runs that report failures,
- 3 or more edits to the same file in the session,
- 8 turns in a row without a successful edit.

## When to step down

Only after 5 clean turns in a row (no failed commands), and only if switching does not throw away a warm cache for nothing: either the strong model's cache is already cold, or the cheaper calls pay back the cost of the switch within 3 calls.

## When not to switch at all

- Fewer than 3 calls since the last switch.
- Already 6 switches in this task.
- The strong model's cache is warm and switching would make the next call more than 3x dearer than staying.

None of these three hold back a step-up, a provider failover or a floor. The first two also hold back the cost ceiling; the third does not. The very first call of a task is never held back (there is no cache yet).

## When a provider fails

On a "too many requests" (429) or "overloaded" (503) error, the next try goes to the other tier, and that provider is avoided for 15 minutes. The floor is re-checked after this, so a sensitive task is never moved down by an outage; it waits and retries on its own tier instead.

## Sub-tasks

The agent may hand a self-contained job (for example "find where X is defined") to a fresh helper that receives a short written brief instead of the whole conversation. Helpers use the cheap tier unless the brief names a sensitive path, at most 3 per task, 10 minutes each.

## Order the rules are applied

1 provider failure, 2 engine advice (only if at least 60% confident), 3 step up, 4 step down, 5 latency target, 6 cost ceiling, 7 no-switch, 7b provider cooldown, 8 floor (always last).

## Turning it off

Type `/route off` in Pi: routing stops and Pi stays on the strong model (configuration A's model). `/route on` turns it back on. Or start Pi with a model name instead of `router/auto`, or set `"routing_enabled": false` in the policy file.

## Change log

See `change_log` in the policy file. Rules have not changed since 1.0.0; only the model pool changed, because of free-tier limits found during the runs (details in KNOWN_GAPS.md).
