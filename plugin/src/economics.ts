// Routed harness: switch-cost model. Written for this repository.
// Estimates the reference cost of the NEXT call if we stay on the current model or switch,
// from the prefix size, whether each model's cache is still warm, and the policy's prices.
import type { Policy, Price } from "./policy.ts";

export interface CacheClock {
	/** epoch ms of the last call that each model answered */
	lastCallAt: Record<string, number>;
	/** prompt tokens of that model's last call (what its cache can hold) */
	lastPrefixTokens: Record<string, number>;
	/** epoch ms of the last compaction: every cache is cold after it */
	compactedAt: number;
}

export interface SwitchEstimate {
	fromModel: string;
	toModel: string;
	prefixTokens: number;
	newTokens: number;
	expectedOutputTokens: number;
	cacheWarm: boolean;          // is the current model's cache warm?
	targetCacheWarm: boolean;    // is the target model's cache warm? (only if it answered recently with the same prefix)
	idleSeconds: number | null;
	stayUsd: number;
	switchUsd: number;
	perCallSavingUsd: number;    // warm-vs-warm saving per later call if we switch
	paybackCalls: number | null; // calls after which the switch has paid for itself (null = never)
	method: string;
}

export function priceOf(p: Policy, refModel: string): Price {
	const v = p.reference_prices_usd_per_million_tokens[refModel];
	if (!v || typeof v === "string") throw new Error(`routed-harness: no reference price for ${refModel}`);
	return v;
}

export function isWarm(p: Policy, clock: CacheClock, modelKey: string, provider: string, now: number): { warm: boolean; idle: number | null } {
	const last = clock.lastCallAt[modelKey];
	if (!last) return { warm: false, idle: null };
	const idle = (now - last) / 1000;
	const ttl = p.cache_lifetime_seconds[provider] ?? 300;
	return { warm: idle <= ttl && clock.compactedAt < last, idle };
}

/** cost of one call: cached part at cache_read, uncached at input (+ write premium), plus output */
function callCost(pr: Price, cached: number, uncached: number, out: number): number {
	const writePremium = Math.max(0, pr.cache_write - pr.input);
	return (cached * pr.cache_read + uncached * (pr.input + writePremium) + out * pr.output) / 1e6;
}

export function estimateSwitch(
	p: Policy,
	clock: CacheClock,
	from: { key: string; provider: string; ref: string },
	to: { key: string; provider: string; ref: string },
	prefixTokens: number,
	newTokens: number,
	expectedOutputTokens: number,
	now: number,
): SwitchEstimate {
	const pf = priceOf(p, from.ref);
	const pt = priceOf(p, to.ref);
	const cur = isWarm(p, clock, from.key, from.provider, now);
	const tgt = from.key === to.key ? cur : isWarm(p, clock, to.key, to.provider, now);
	// Cached part on a warm cache: the prefix the model last saw (capped at the current prefix).
	const cachedFrom = cur.warm ? Math.min(clock.lastPrefixTokens[from.key] ?? 0, prefixTokens) : 0;
	const cachedTo = tgt.warm ? Math.min(clock.lastPrefixTokens[to.key] ?? 0, prefixTokens) : 0;
	const stay = callCost(pf, cachedFrom, prefixTokens - cachedFrom, expectedOutputTokens);
	const sw = callCost(pt, cachedTo, prefixTokens - cachedTo, expectedOutputTokens);
	// Later calls: both warm, each adds ~newTokens uncached.
	const nextStay = callCost(pf, prefixTokens, newTokens, expectedOutputTokens);
	const nextSw = callCost(pt, prefixTokens, newTokens, expectedOutputTokens);
	const saving = nextStay - nextSw;
	let payback: number | null = null;
	if (sw <= stay) payback = 0;
	else if (saving > 0) payback = Math.ceil((sw - stay) / saving);
	return {
		fromModel: from.key, toModel: to.key, prefixTokens, newTokens, expectedOutputTokens,
		cacheWarm: cur.warm, targetCacheWarm: tgt.warm, idleSeconds: cur.idle,
		stayUsd: stay, switchUsd: sw, perCallSavingUsd: saving, paybackCalls: payback,
		method: "reference prices; warm = idle <= cache_lifetime and no compaction since last call; cached = min(last prefix, prefix)",
	};
}

/** What a reported usage cost at given per-million prices. */
export function usageCost(pr: Price, u: { input: number; output: number; cacheRead: number; cacheWrite: number }) {
	const cached = (u.cacheRead * pr.cache_read) / 1e6;
	const uncached = (u.input * pr.input + u.cacheWrite * pr.cache_write) / 1e6;
	const output = (u.output * pr.output) / 1e6;
	return { cached, uncached, output, total: cached + uncached + output };
}
