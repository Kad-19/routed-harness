// Unit tests for the policy, engines and switch-cost model. Run: npm test (from tests/), see README.
import { test } from "node:test";
import assert from "node:assert/strict";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { writeFileSync, readFileSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { loadPolicy, decide, floorFor, type RouterState } from "../plugin/src/policy.ts";
import { extractFeatures } from "../plugin/src/features.ts";
import { estimateSwitch, type CacheClock } from "../plugin/src/economics.ts";
import { ENGINES } from "../plugin/src/engines/index.ts";

const here = dirname(fileURLToPath(import.meta.url));
const POLICY = join(here, "..", "policy", "policy.json");
const p = loadPolicy(POLICY);

const baseFeatures = (over: Partial<ReturnType<typeof extractFeatures>> = {}) => ({
	...extractFeatures([{ role: "user", content: "Fix the bug in utils/strings.py" }], 6),
	...over,
});
const st = (over: Partial<RouterState> = {}): RouterState => ({ tier: 1, effort: "medium", callsSinceSwitch: 10, switches: 0, cleanTurns: 0, ...over });
const coldEst = (to: number) => ({ fromModel: "a", toModel: "b", prefixTokens: 30000, newTokens: 500, expectedOutputTokens: 500, cacheWarm: false, targetCacheWarm: false, idleSeconds: null, stayUsd: 0.01, switchUsd: 0.02, perCallSavingUsd: 0.001, paybackCalls: 2, method: "" });

test("loader fails loudly when a floor has no min_tier (incident 1)", () => {
	const raw = JSON.parse(readFileSync(POLICY, "utf8"));
	delete raw.floors[0].min_tier;
	raw.floors[0].floor_tier = 2;
	const f = join(mkdtempSync(join(tmpdir(), "rh-")), "policy.json");
	writeFileSync(f, JSON.stringify(raw));
	assert.throws(() => loadPolicy(f), /min_tier/);
});

test("loader refuses a policy without floors", () => {
	const raw = JSON.parse(readFileSync(POLICY, "utf8"));
	delete raw.floors;
	const f = join(mkdtempSync(join(tmpdir(), "rh-")), "policy.json");
	writeFileSync(f, JSON.stringify(raw));
	assert.throws(() => loadPolicy(f), /floors missing/);
});

test("engine advice can never go below a floor", () => {
	const f = baseFeatures({ paths: ["src/payments/ledger.py"] });
	for (const e of Object.values(ENGINES)) {
		const advice = { tier: 1, effort: "low" as const, confidence: 0.99, why: "injected: a small model is fine" };
		const d = decide(p, st({ tier: 2 }), f, advice, coldEst, { taskRefSpendUsd: 0, medianLatencyMsByTier: {} });
		assert.equal(d.tier, 2, `engine ${e.name}`);
	}
});

test("floor holds through a 429 failover (incident 3)", () => {
	const f = baseFeatures({ paths: ["auth/session.py"] });
	const d = decide(p, st({ tier: 2 }), f, { tier: 2, effort: "medium", confidence: 0.9, why: "" }, coldEst, { failedStatus: 429, taskRefSpendUsd: 0, medianLatencyMsByTier: {} });
	assert.equal(d.tier, 2);
	assert.match(d.rule, /floor/);
});

test("floor holds above the cost ceiling", () => {
	const f = baseFeatures({ paths: ["payments/x.py"] });
	const d = decide(p, st({ tier: 2 }), f, { tier: 2, effort: "medium", confidence: 0.9, why: "" }, coldEst, { taskRefSpendUsd: 99, medianLatencyMsByTier: {} });
	assert.equal(d.tier, 2);
});

test("429 without a floor fails over to the other tier", () => {
	const d = decide(p, st({ tier: 1 }), baseFeatures(), { tier: 1, effort: "medium", confidence: 0.9, why: "" }, coldEst, { failedStatus: 429, taskRefSpendUsd: 0, medianLatencyMsByTier: {} });
	assert.equal(d.tier, 2);
	assert.equal(d.rule, "failover_429");
});

test("step-up on failed commands and failing tests", () => {
	const f = baseFeatures({ failedCommandsRecent: 2 });
	const d = decide(p, st({ tier: 1 }), f, { tier: 1, effort: "medium", confidence: 0.4, why: "" }, coldEst, { taskRefSpendUsd: 0, medianLatencyMsByTier: {} });
	assert.equal(d.tier, 2);
	assert.match(d.rule, /^step_up/);
});

test("step-up at top tier raises effort instead", () => {
	const f = baseFeatures({ failingTestRunsRecent: 1 });
	const d = decide(p, st({ tier: 2, effort: "medium" }), f, { tier: 2, effort: "medium", confidence: 0.4, why: "" }, coldEst, { taskRefSpendUsd: 0, medianLatencyMsByTier: {} });
	assert.equal(d.tier, 2);
	assert.equal(d.effort, "high");
});

test("step-down blocked on a warm cache when the switch does not pay back", () => {
	const warmEst = (to: number) => ({ ...coldEst(to), cacheWarm: true, paybackCalls: 20 });
	const d = decide(p, st({ tier: 2, cleanTurns: 9 }), baseFeatures(), { tier: 1, effort: "medium", confidence: 0.9, why: "" }, warmEst, { taskRefSpendUsd: 0, medianLatencyMsByTier: {} });
	assert.equal(d.tier, 2);
	assert.equal(d.rule, "step_down_blocked");
});

test("step-down allowed when the cache is cold after clean turns", () => {
	const d = decide(p, st({ tier: 2, cleanTurns: 9 }), baseFeatures(), { tier: 1, effort: "medium", confidence: 0.9, why: "" }, coldEst, { taskRefSpendUsd: 0, medianLatencyMsByTier: {} });
	assert.equal(d.tier, 1);
});

test("no-switch: too soon after the last switch", () => {
	const d = decide(p, st({ tier: 1, callsSinceSwitch: 1 }), baseFeatures(), { tier: 2, effort: "medium", confidence: 0.9, why: "" }, coldEst, { taskRefSpendUsd: 0, medianLatencyMsByTier: {} });
	assert.equal(d.tier, 1);
	assert.match(d.rule, /no_switch\(min_calls/);
});

test("no-switch: max switches per task", () => {
	const d = decide(p, st({ tier: 1, switches: 6 }), baseFeatures(), { tier: 2, effort: "medium", confidence: 0.9, why: "" }, coldEst, { taskRefSpendUsd: 0, medianLatencyMsByTier: {} });
	assert.equal(d.tier, 1);
});

test("latency target steps a slow top tier down", () => {
	const d = decide(p, st({ tier: 2 }), baseFeatures(), { tier: 2, effort: "medium", confidence: 0.4, why: "" }, coldEst, { taskRefSpendUsd: 0, medianLatencyMsByTier: { 2: 90000 } });
	assert.equal(d.tier, 1);
	assert.match(d.rule, /latency_target/);
});

test("floors match nested paths and ignore lookalikes", () => {
	assert.equal(floorFor(p, ["src/auth/login.py"]).tier, 2);
	assert.equal(floorFor(p, ["docs/author.md"]).tier, 0);
});

test("switch estimate follows the brief's worked example ratios", () => {
	// 60k prefix on a warm frontier cache vs a cold model at 1/5 price, ignoring output.
	const pol = JSON.parse(JSON.stringify(p));
	pol.reference_prices_usd_per_million_tokens["x/frontier"] = { input: 5, output: 0, cache_read: 0.25, cache_write: 6.25 };
	pol.reference_prices_usd_per_million_tokens["x/cheap"] = { input: 1, output: 0, cache_read: 0.05, cache_write: 1.25 };
	pol.cache_lifetime_seconds.x = 300;
	const now = 1_000_000;
	const clock: CacheClock = { lastCallAt: { "x/f": now - 10_000 }, lastPrefixTokens: { "x/f": 60_000 }, compactedAt: 0 };
	const e = estimateSwitch(pol, clock, { key: "x/f", provider: "x", ref: "x/frontier" }, { key: "x/c", provider: "x", ref: "x/cheap" }, 60_000, 0, 0, now);
	assert.ok(Math.abs(e.stayUsd - 60_000 * 0.25 / 1e6) < 1e-9);   // 3,000 token-equivalents at frontier input price
	assert.ok(Math.abs(e.switchUsd - 60_000 * 1.25 / 1e6) < 1e-9);  // 15,000 token-equivalents
	assert.ok(Math.abs(e.switchUsd / e.stayUsd - 5) < 1e-9);
});

test("compaction makes the cache cold", () => {
	const now = 1_000_000;
	const clock: CacheClock = { lastCallAt: { "google/gemini-4-hydrogen": now - 5_000 }, lastPrefixTokens: { "google/gemini-4-hydrogen": 40_000 }, compactedAt: now - 1_000 };
	const e = estimateSwitch(p, clock, { key: "google/gemini-4-hydrogen", provider: "google", ref: "google/gemini-4-hydrogen" }, { key: "openrouter/nvidia/nemotron-3-ultra-550b-a55b:free", provider: "openrouter", ref: "openrouter/nvidia/nemotron-3-ultra-550b-a55b" }, 40_000, 100, 100, now);
	assert.equal(e.cacheWarm, false);
});

test("features: failed commands, failing tests, same-file edits", () => {
	const msgs: any[] = [{ role: "user", content: "fix it" }];
	for (let i = 0; i < 3; i++) {
		msgs.push({ role: "assistant", content: [{ type: "toolCall", id: `e${i}`, name: "edit", arguments: { path: "a/b.py" } }, { type: "toolCall", id: `t${i}`, name: "bash", arguments: { command: "pytest -q" } }], usage: { input: 100, output: 10, cacheRead: 1000, cacheWrite: 0 } });
		msgs.push({ role: "toolResult", toolCallId: `e${i}`, toolName: "edit", isError: false, content: [{ type: "text", text: "ok" }] });
		msgs.push({ role: "toolResult", toolCallId: `t${i}`, toolName: "bash", isError: true, content: [{ type: "text", text: "1 failed, 2 passed\nCommand exited with code 1" }] });
	}
	const f = extractFeatures(msgs, 6);
	assert.equal(f.maxSameFileEdits, 3);
	assert.equal(f.failedCommandsRecent, 3);
	assert.equal(f.failingTestRunsRecent, 3);
	assert.equal(f.lastReportedPromptTokens, 1100);
});

test("engines share one interface and both use no LLM", async () => {
	for (const e of Object.values(ENGINES)) {
		const a = await e.suggest(baseFeatures(), { currentTier: 1, maxTier: 2 });
		assert.ok([1, 2].includes(a.tier) && a.confidence >= 0 && a.confidence <= 1);
		assert.equal(e.usesLLM, false);
	}
});

test("quota cooldown skips a tier, but never below a floor", () => {
	const d1 = decide(p, st({ tier: 1 }), baseFeatures(), { tier: 1, effort: "medium", confidence: 0.9, why: "" }, coldEst, { taskRefSpendUsd: 0, medianLatencyMsByTier: {}, unavailableTiers: [1] });
	assert.equal(d1.tier, 2);
	assert.match(d1.rule, /quota_cooldown/);
	const d2 = decide(p, st({ tier: 2 }), baseFeatures({ paths: ["auth/x.py"] }), { tier: 2, effort: "medium", confidence: 0.9, why: "" }, coldEst, { taskRefSpendUsd: 0, medianLatencyMsByTier: {}, unavailableTiers: [2] });
	assert.equal(d2.tier, 2);
});
