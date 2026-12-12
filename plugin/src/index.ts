// Routed harness: Pi extension entry point. Written for this repository (Kidus, TRP2 Week 1).
// Registers the virtual model `router/auto`. Pi calls route() before EVERY LLM request; route() asks the
// engine for advice, lets the policy decide, prices the switch, and writes one JSONL decision record
// (completed with the provider-reported usage when the response ends).
// Usage: pi -e ./plugin --model router/auto      Turn off: /route off   (or run Pi with a physical --model)
import { existsSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { loadPolicy, decide, maxTier, type Policy, type RouterState } from "./policy.ts";
import { extractFeatures } from "./features.ts";
import { estimateSwitch, priceOf, usageCost, type CacheClock, type SwitchEstimate } from "./economics.ts";
import { getEngine } from "./engines/index.ts";
import type { Effort } from "./engines/types.ts";
import { writeRecord, buildReceipt, receiptText, writeReceipt, type CallRecord } from "./trace.ts";
import { registerSubtaskTool } from "./subtask.ts";
import { patchGeminiPayload } from "./gemini-compat.ts";

export const PLUGIN_VERSION = "1.0.0";
const here = dirname(fileURLToPath(import.meta.url));

function findPolicy(): string {
	const cands = [process.env.ROUTER_POLICY, join(here, "..", "policy.json"), join(here, "..", "..", "policy", "policy.json")].filter(Boolean) as string[];
	const hit = cands.find((c) => existsSync(c));
	if (!hit) throw new Error(`routed-harness: no policy file found (looked in ${cands.join(", ")})`);
	return hit;
}

export default function routedHarness(pi: ExtensionAPI) {
	const policyPath = findPolicy();
	const policy: Policy = loadPolicy(policyPath); // throws loudly on a missing floor
	const engineName = process.env.ROUTER_ENGINE || policy.engine;
	const engine = getEngine(engineName);
	const level = process.env.ROUTER_LEVEL || "call"; // "subtask" inside a child process
	const parentSession = process.env.ROUTER_PARENT_SESSION;
	const taskId = process.env.ROUTER_TASK_ID || null;
	let enabled = policy.routing_enabled && process.env.ROUTER_OFF !== "1";

	const clock: CacheClock = { lastCallAt: {}, lastPrefixTokens: {}, compactedAt: 0 };
	const calls: CallRecord[] = [];
	const subtaskCalls: CallRecord[] = [];
	const latencyByTier: Record<number, number[]> = {};
	const recent: string[] = []; // plain-words lines for /route
	let refSpend = 0;
	const cooldownUntil: Record<string, number> = {}; // provider -> epoch ms
	let callIndex = 0;
	let sessionId = "unknown";
	let pending: null | { rec: Record<string, any>; routeAt: number; tier: number | null; refModel: string; chosenEst: SwitchEstimate | null; switched: boolean } = null;

	const tierOf = (provider: string, id: string): number | null => {
		for (const [t, s] of Object.entries(policy.tiers)) if (s.provider === provider && s.model === id) return Number(t);
		return null;
	};
	const key = (t: number) => `${policy.tiers[String(t)].provider}/${policy.tiers[String(t)].model}`;
	const spec = (t: number) => policy.tiers[String(t)];
	const median = (a: number[]) => { const s = [...a].sort((x, y) => x - y); return s.length ? s[Math.floor((s.length - 1) / 2)] : undefined; };
	const sid = () => parentSession || sessionId;

	pi.on("session_start", async (_e, ctx) => {
		sessionId = ctx.sessionManager.getSessionId?.() ?? `s${Date.now()}`;
		writeRecord(sid(), {
			type: "plugin_loaded", ts: new Date().toISOString(), plugin: "routed-harness", plugin_version: PLUGIN_VERSION,
			policy_version: policy.version, policy_path: policyPath, engine: engine.name, engine_uses_llm: engine.usesLLM,
			level, task_id: taskId, routing_enabled: enabled, harbor: existsSync("/logs/agent"), cwd: process.cwd(), pi_model_selected: ctx.model ? `${ctx.model.provider}/${ctx.model.id}` : null,
		});
		if (!enabled && level === "call") await pinModel(ctx, "ROUTER_OFF at startup");
	});

	async function pinModel(ctx: any, why: string) {
		const t = spec(policy.pinned_model_tier);
		const m = ctx.modelRegistry.find(t.provider, t.model);
		if (m) await pi.setModel(m);
		writeRecord(sid(), { type: "routing_off", ts: new Date().toISOString(), pinned: `${t.provider}/${t.model}`, why });
	}

	pi.registerVirtualModel<RouterState>({
		provider: "router",
		id: "auto",
		name: "Routed harness (policy-governed)",
		thinkingLevels: ["low", "medium", "high"],
		contextWindow: 262_144,
		maxTokens: 32_000,
		async route(request, ctx) {
			const now = Date.now();
			const top = maxTier(policy);
			const f = extractFeatures(request.messages, policy.step_up.window_turns);

			// Requests outside the agent loop (compaction summaries): cheapest tier, no state.
			if (request.reason === "direct") {
				const t = 1;
				pending = { rec: { type: "decision", level: "direct", rule: "direct_request_cheapest_tier", to: { tier: t, model: key(t) } }, routeAt: now, tier: t, refModel: spec(t).reference_price_model, chosenEst: null, switched: false };
				return { model: mustFind(ctx, t), thinkingLevel: "low" };
			}

			const first = !request.state;
			const st: RouterState = request.state
				? { ...request.state }
				: { tier: policy.default_tier, effort: spec(policy.default_tier).default_effort, callsSinceSwitch: 99, switches: 0, cleanTurns: 0 };
			if (!first) {
				st.cleanTurns = f.lastToolError || f.failedCommandsRecent > 0 ? 0 : st.cleanTurns + 1;
			}
			// If routing was turned off mid-run, stay on the pinned model.
			if (!enabled) {
				const t = policy.pinned_model_tier;
				pending = { rec: { type: "decision", level, rule: "routing_off", to: { tier: t, model: key(t) } }, routeAt: now, tier: t, refModel: spec(t).reference_price_model, chosenEst: null, switched: false };
				return { model: mustFind(ctx, t), thinkingLevel: spec(t).default_effort as any, state: st };
			}

			const failedMsg = request.failed?.message?.errorMessage ?? "";
			const failedStatus = request.reason === "retry" ? Number((failedMsg.match(/\b(429|503)\b/) ?? [])[1]) || undefined : undefined;

			const advice = await engine.suggest(f, { currentTier: st.tier, maxTier: top });
			const outs = calls.map((c) => c.usage.output);
			const expOut = outs.length ? Math.round(outs.reduce((a, b) => a + b, 0) / outs.length) : 800;
			const est = (to: number) => estimateSwitch(policy, clock,
				{ key: key(st.tier), provider: spec(st.tier).provider, ref: spec(st.tier).reference_price_model },
				{ key: key(to), provider: spec(to).provider, ref: spec(to).reference_price_model },
				f.prefixTokensEst, f.newTokensSinceLastCall, expOut, now);
			const medLat: Record<number, number> = {};
			for (const [t, a] of Object.entries(latencyByTier)) { const m = median(a); if (m !== undefined && a.length >= 3) medLat[Number(t)] = m; }

			if (failedStatus && request.failed?.model) cooldownUntil[request.failed.model.provider] = now + policy.failover.cooldown_seconds * 1000;
			const unavailable = Object.keys(policy.tiers).map(Number).filter((t) => (cooldownUntil[spec(t).provider] ?? 0) > now);
			const d = decide(policy, st, f, advice, est, { failedStatus, taskRefSpendUsd: refSpend, medianLatencyMsByTier: medLat, unavailableTiers: unavailable, first });
			const switched = d.switched && !first;
			const other = d.tier !== st.tier ? d.tier : (st.tier === top ? 1 : top);
			const e = est(other);
			const fromTier = st.tier;
			const next: RouterState = {
				tier: d.tier, effort: d.effort,
				callsSinceSwitch: switched ? 0 : st.callsSinceSwitch + 1,
				switches: st.switches + (switched ? 1 : 0),
				cleanTurns: st.cleanTurns,
			};
			const rule = first ? `initial:${d.rule}` : d.rule;
			const lost = switched ? [
				`prompt cache of ${key(fromTier)}: ~${f.prefixTokensEst} prompt tokens re-sent to ${key(d.tier)} (cache ${e.targetCacheWarm ? "warm" : "cold"} there)`,
				`thinking blocks from ${key(fromTier)} are dropped by Pi when replayed to a different model`,
				`Gemini thought signatures on earlier tool calls are stripped and tool-call ids may be renormalised for the new provider`,
			] : [];
			const rec = {
				type: "decision", v: 1, ts: new Date(now).toISOString(), session: sid(), task_id: taskId, call_index: callIndex++, level,
				reason: request.reason, policy_version: policy.version,
				engine: { name: engine.name, inputs: f, output: advice },
				rule, rules_considered: d.rules_considered,
				from: { tier: fromTier, model: key(fromTier), effort: st.effort },
				to: { tier: d.tier, model: key(d.tier), effort: d.effort },
				switched, floor: d.floor,
				estimates: {
					stay_usd: e.stayUsd, switch_usd: e.switchUsd, switch_target: e.toModel, cache_warm: e.cacheWarm, target_cache_warm: e.targetCacheWarm,
					idle_seconds: e.idleSeconds, prefix_tokens: e.prefixTokens, new_tokens: e.newTokens, expected_output_tokens: e.expectedOutputTokens,
					per_call_saving_usd: e.perCallSavingUsd, payback_calls: e.paybackCalls, method: e.method,
				},
				failed_status: failedStatus ?? null,
				providers_cooling_down: Object.entries(cooldownUntil).filter(([, t]) => t > now).map(([k]) => k),
				lost_at_switch: lost,
				state_after: next,
			};
			pending = { rec, routeAt: now, tier: d.tier, refModel: spec(d.tier).reference_price_model, chosenEst: e, switched };
			recent.push(plainWords(rec));
			if (recent.length > 20) recent.shift();
			return { model: mustFind(ctx, d.tier), thinkingLevel: d.effort as any, state: next };
		},
	});

	function mustFind(ctx: any, t: number) {
		const s = spec(t);
		const m = ctx.modelRegistry.find(s.provider, s.model);
		if (!m) throw new Error(`routed-harness: model ${s.provider}/${s.model} (tier ${t}) is not in Pi's catalog`);
		return m;
	}

	function plainWords(r: any): string {
		const what = r.switched ? `switched from ${r.from.model} to ${r.to.model}` : `stayed on ${r.to.model}`;
		const est = r.estimates;
		return `#${r.call_index} ${what} (effort ${r.to.effort}) because ${r.rule}. Engine "${r.engine.name}" advised tier ${r.engine.output.tier} (${r.engine.output.why}, confidence ${r.engine.output.confidence.toFixed(2)}). ` +
			`Next call estimate: stay $${est.stay_usd.toFixed(5)} vs switch to ${est.switch_target} $${est.switch_usd.toFixed(5)} (cache ${est.cache_warm ? "warm" : "cold"}, prefix ~${est.prefix_tokens} tokens).`;
	}

	pi.on("message_end", async (event: any, ctx) => {
		const m = event.message;
		if (m?.role !== "assistant") return;
		const now = Date.now();
		const u = { input: m.usage?.input ?? 0, output: m.usage?.output ?? 0, cacheRead: m.usage?.cacheRead ?? 0, cacheWrite: m.usage?.cacheWrite ?? 0 };
		const tier = tierOf(m.provider, m.model);
		const refModel = tier ? spec(tier).reference_price_model : (pending?.refModel ?? spec(policy.pinned_model_tier).reference_price_model);
		const ref = usageCost(priceOf(policy, refModel), u);
		const paidP = policy.prices_paid_usd_per_million_tokens[`${m.provider}/${m.model}`];
		const paid = paidP ? usageCost(paidP, u).total : null;
		const latencyMs = now - (m.timestamp ?? pending?.routeAt ?? now);
		const k = `${m.provider}/${m.model}`;
		if (m.stopReason === "error" && /\b(429|503)\b/.test(m.errorMessage ?? "")) cooldownUntil[m.provider] = now + policy.failover.cooldown_seconds * 1000;
		const prompt = u.input + u.cacheRead + u.cacheWrite;
		clock.lastCallAt[k] = now;
		clock.lastPrefixTokens[k] = prompt;
		refSpend += ref.total;
		if (tier !== null) (latencyByTier[tier] ??= []).push(latencyMs);
		const cr: CallRecord = { tier, provider: m.provider, model: m.model, refModel, usage: u, latencyMs, switched: !!pending?.switched, level };
		calls.push(cr);
		const rec = pending?.rec ?? { type: "decision", level, rule: enabled ? "unrouted_call" : "routing_off", to: { tier, model: k } };
		const est = pending?.chosenEst;
		const estimateForChosen = est ? (pending!.switched ? est.switchUsd : est.stayUsd) : null;
		Object.assign(rec, {
			answered_by: { provider: m.provider, model: m.model, response_model: m.responseModel ?? null, thinking_level: m.thinkingLevel ?? null },
			stop_reason: m.stopReason, error: m.errorMessage ?? null,
			usage: u, prompt_tokens: prompt, latency_ms: latencyMs,
			cost_paid_usd: paid, cost_reference_usd: ref,
			estimate_check: estimateForChosen !== null ? { estimated_usd: estimateForChosen, actual_reference_usd: ref.total, error_usd: ref.total - estimateForChosen } : null,
			outcome: null,
		});
		writeRecord(sid(), rec);
		pending = null;
	});

	// Gemini 3 needs a signature on every earlier function call; Pi drops foreign ones after a switch.
	pi.on("before_provider_request", (event: any, ctx: any) => {
		if (!Array.isArray(event?.payload?.contents)) return; // only Gemini payloads carry "contents"
		const r = patchGeminiPayload(event.payload);
		if (r.patched && pending) pending.rec.gemini_signature_patch = { function_calls_patched: r.patched };
		return r.patched ? r.payload : undefined;
	});

	pi.on("session_compact", async (event: any) => {
		clock.compactedAt = Date.now();
		writeRecord(sid(), { type: "compaction", ts: new Date().toISOString(), reason: event.reason, cache_reset: true, note: "every model's cache is treated as cold after a compaction" });
	});

	pi.on("model_select", async (event: any) => {
		writeRecord(sid(), { type: "model_select", ts: new Date().toISOString(), model: `${event.model?.provider}/${event.model?.id}`, previous: event.previousModel ? `${event.previousModel.provider}/${event.previousModel.id}` : null, source: event.source });
	});

	const emitReceipt = (final: boolean) => {
		if (level !== "call") return null;
		const r = buildReceipt(policy, calls, subtaskCalls, { session: sid(), task_id: taskId, engine: engine.name, final });
		writeReceipt(sid(), r);
		return r;
	};
	pi.on("agent_settled", async () => { emitReceipt(false); });
	pi.on("session_shutdown", async () => {
		const r = emitReceipt(true);
		if (r) { writeRecord(sid(), r as any); process.stderr.write("\n" + receiptText(r) + "\n"); }
	});

	pi.registerCommand("route", {
		description: "Explain recent routing decisions; /route off | on | receipt",
		handler: async (args, ctx) => {
			const a = (args || "").trim();
			if (a === "off") { enabled = false; await pinModel(ctx, "/route off"); ctx.ui.notify(`Routing off. Pinned to ${key(policy.pinned_model_tier)}.`, "info"); return; }
			if (a === "on") {
				enabled = true;
				const v = ctx.modelRegistry.find("router", "auto");
				if (v) await pi.setModel(v);
				ctx.ui.notify("Routing on (router/auto).", "info"); return;
			}
			if (a === "receipt") { const r = emitReceipt(false); ctx.ui.notify(r ? receiptText(r) : "No receipt in a sub-task.", "info"); return; }
			ctx.ui.notify(recent.length ? recent.slice(-5).join("\n") : `No routing decisions yet (routing ${enabled ? "on" : "off"}, policy v${policy.version}, engine ${engine.name}).`, "info");
		},
	});

	if (level === "call" && policy.subtasks.enabled) {
		registerSubtaskTool(pi, policy, { sid, taskId, onCalls: (cs) => { subtaskCalls.push(...cs); for (const c of cs) refSpend += usageCost(priceOf(policy, c.refModel), c.usage).total; } });
	}
}
