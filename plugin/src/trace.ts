// Routed harness: JSONL decision records and the end-of-task receipt. Written for this repository.
import { appendFileSync, existsSync, mkdirSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import type { Policy } from "./policy.ts";
import { priceOf, usageCost } from "./economics.ts";

export function traceDir(): string {
	// Inside a Harbor trial, /logs/agent is downloaded with the run: write there.
	const d = process.env.ROUTER_TRACE_DIR || (existsSync("/logs/agent") ? "/logs/agent/router" : join(homedir(), ".pi", "router-traces"));
	mkdirSync(d, { recursive: true });
	return d;
}

export function writeRecord(sessionId: string, rec: Record<string, unknown>) {
	appendFileSync(join(traceDir(), `${sessionId}.jsonl`), JSON.stringify(rec) + "\n");
}

export interface CallRecord {
	tier: number | null;
	provider: string;
	model: string;
	refModel: string;
	usage: { input: number; output: number; cacheRead: number; cacheWrite: number };
	latencyMs: number;
	switched: boolean;
	level: string;
}

export function buildReceipt(p: Policy, calls: CallRecord[], subtaskCalls: CallRecord[], meta: Record<string, unknown>) {
	const all = [...calls, ...subtaskCalls];
	const pinned = p.tiers[String(p.pinned_model_tier)];
	const pinnedPrice = priceOf(p, pinned.reference_price_model);
	const mix: Record<string, { calls: number; input: number; cacheRead: number; cacheWrite: number; output: number; referenceUsd: number }> = {};
	let ref = 0, pinnedEst = 0, paid = 0, inTok = 0, cacheTok = 0;
	for (const c of all) {
		const k = `${c.provider}/${c.model}`;
		const m = (mix[k] ??= { calls: 0, input: 0, cacheRead: 0, cacheWrite: 0, output: 0, referenceUsd: 0 });
		const rc = usageCost(priceOf(p, c.refModel), c.usage).total;
		m.calls++; m.input += c.usage.input; m.cacheRead += c.usage.cacheRead; m.cacheWrite += c.usage.cacheWrite; m.output += c.usage.output; m.referenceUsd += rc;
		ref += rc;
		pinnedEst += usageCost(pinnedPrice, c.usage).total;
		const pp = p.prices_paid_usd_per_million_tokens[k];
		if (pp) paid += usageCost(pp, c.usage).total;
		inTok += c.usage.input + c.usage.cacheRead + c.usage.cacheWrite;
		cacheTok += c.usage.cacheRead;
	}
	return {
		type: "receipt",
		...meta,
		policy_version: p.version,
		calls: all.length,
		subtask_calls: subtaskCalls.length,
		switches: calls.filter((c) => c.switched).length,
		model_mix: mix,
		cost_paid_usd: paid,
		cost_reference_usd: ref,
		cache_hit_rate: inTok ? cacheTok / inTok : 0,
		pinned_to_A_estimate_usd: pinnedEst,
		pinned_to_A_label: `ESTIMATE: the same token counts priced at ${pinned.label} (configuration A's model). A real pinned run would take a different path and use different tokens.`,
	};
}

export function receiptText(r: ReturnType<typeof buildReceipt>): string {
	const lines = [`── routed-harness receipt (policy v${r.policy_version}) ──`];
	for (const [k, m] of Object.entries(r.model_mix))
		lines.push(`  ${k}: ${m.calls} calls, ${m.input + m.cacheRead + m.cacheWrite} in (${m.cacheRead} cached), ${m.output} out, ref $${m.referenceUsd.toFixed(4)}`);
	lines.push(`  switches: ${r.switches}   subtask calls: ${r.subtask_calls}   cache hit rate: ${(r.cache_hit_rate * 100).toFixed(1)}%`);
	lines.push(`  cost paid: $${r.cost_paid_usd.toFixed(4)}   reference cost: $${r.cost_reference_usd.toFixed(4)}`);
	lines.push(`  pinned-to-A cost: $${r.pinned_to_A_estimate_usd.toFixed(4)}  (${r.pinned_to_A_label})`);
	return lines.join("\n");
}

export function writeReceipt(sessionId: string, r: object) {
	writeFileSync(join(traceDir(), `${sessionId}.receipt.json`), JSON.stringify(r, null, 2));
}
