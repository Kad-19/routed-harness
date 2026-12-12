// Routed harness: policy loader and the policy decision.
// Written for this repository (not forked). The policy decides; engines only advise.
import { readFileSync } from "node:fs";
import type { EngineAdvice, Effort } from "./engines/types.ts";
import type { Features } from "./features.ts";
import type { SwitchEstimate } from "./economics.ts";

export interface TierSpec {
	provider: string;
	model: string;
	label: string;
	default_effort: Effort;
	reference_price_model: string;
}
export interface Price { input: number; output: number; cache_read: number; cache_write: number }
export interface Floor { name: string; path_prefixes: string[]; min_tier: number }
export interface Policy {
	version: string;
	routing_enabled: boolean;
	engine: string;
	engine_min_confidence: number;
	default_tier: number;
	tiers: Record<string, TierSpec>;
	pinned_model_tier: number;
	reference_prices_usd_per_million_tokens: Record<string, Price | string>;
	prices_paid_usd_per_million_tokens: Record<string, Price>;
	cache_lifetime_seconds: Record<string, number>;
	cost_ceiling_usd_per_task: number;
	latency_target_ms_per_call: number;
	floors: Floor[];
	step_up: { window_turns: number; failed_commands: number; failing_test_runs: number; same_file_edits: number; turns_without_progress: number; raise_effort_at_top_tier: boolean };
	step_down: { clean_turns: number; requires_cache_cold_or_payback_calls_at_most: number };
	no_switch: { min_calls_between_switches: number; max_switches_per_task: number; max_warm_switch_penalty_ratio: number };
	failover: { on_status: number[]; recheck_floor: boolean; cooldown_seconds: number };
	subtasks: { enabled: boolean; tier: number; max_per_task: number; timeout_seconds: number };
}

/** Load and validate. Any missing safety field throws: a floor must never silently read as 0. */
export function loadPolicy(path: string): Policy {
	const raw = JSON.parse(readFileSync(path, "utf8"));
	const need = (cond: unknown, what: string) => {
		if (!cond) throw new Error(`routed-harness: policy ${path} is invalid: ${what}`);
	};
	need(typeof raw.version === "string", "version missing");
	need(raw.tiers && Object.keys(raw.tiers).length >= 2, "need at least two tiers");
	need(Array.isArray(raw.floors), "floors missing (refusing to run with no floors)");
	for (const f of raw.floors) {
		need(Number.isInteger(f.min_tier) && f.min_tier >= 1, `floor ${f.name ?? "?"} has no integer min_tier`);
		need(raw.tiers[String(f.min_tier)], `floor ${f.name} names tier ${f.min_tier}, which does not exist`);
		need(Array.isArray(f.path_prefixes) && f.path_prefixes.length > 0, `floor ${f.name} has no path_prefixes`);
	}
	for (const [t, spec] of Object.entries<any>(raw.tiers)) {
		need(spec.provider && spec.model, `tier ${t} lacks provider/model`);
		need(raw.reference_prices_usd_per_million_tokens?.[spec.reference_price_model], `tier ${t} has no reference price`);
	}
	need(raw.tiers[String(raw.default_tier)], "default_tier does not exist");
	need(raw.tiers[String(raw.pinned_model_tier)], "pinned_model_tier does not exist");
	for (const k of ["step_up", "step_down", "no_switch", "failover", "subtasks", "cache_lifetime_seconds"]) need(raw[k], `${k} missing`);
	need(typeof raw.cost_ceiling_usd_per_task === "number", "cost_ceiling_usd_per_task missing");
	need(typeof raw.latency_target_ms_per_call === "number", "latency_target_ms_per_call missing");
	return raw as Policy;
}

export function maxTier(p: Policy): number {
	return Math.max(...Object.keys(p.tiers).map(Number));
}

/** Highest floor that applies to any path this session has touched or the task names. */
export function floorFor(p: Policy, paths: string[]): { tier: number; matched: string[] } {
	let tier = 0;
	const matched: string[] = [];
	for (const f of p.floors) {
		for (const path of paths) {
			const norm = path.replace(/^\.?\/+/, "");
			if (f.path_prefixes.some((pre) => norm.startsWith(pre) || norm.includes(`/${pre}`))) {
				if (f.min_tier > tier) tier = f.min_tier;
				matched.push(`${f.name}:${norm}`);
				break;
			}
		}
	}
	return { tier, matched };
}

export interface RouterState {
	tier: number;
	effort: Effort;
	callsSinceSwitch: number;
	switches: number;
	cleanTurns: number;
}

export interface Decision {
	tier: number;
	effort: Effort;
	rule: string;           // the policy rule that decided
	rules_considered: string[];
	switched: boolean;
	floor: { tier: number; matched: string[] };
}

const EFFORT_UP: Record<Effort, Effort> = { off: "low", minimal: "low", low: "medium", medium: "high", high: "high", xhigh: "xhigh", max: "max" };

/**
 * The policy decision. Order matters and is documented in POLICY.md:
 * 1 failover, 2 engine advice, 3 step-up, 4 step-down, 5 latency, 6 cost ceiling, 7 no-switch, 7b quota cooldown, 8 floor (always last).
 */
export function decide(
	p: Policy,
	st: RouterState,
	f: Features,
	advice: EngineAdvice,
	est: (toTier: number) => SwitchEstimate,
	ctx: { failedStatus?: number; taskRefSpendUsd: number; medianLatencyMsByTier: Record<number, number>; unavailableTiers?: number[]; first?: boolean },
): Decision {
	const considered: string[] = [];
	const cur = st.tier;
	let tier = cur;
	let effort: Effort = st.effort;
	let rule = "stay";
	const top = maxTier(p);

	// 1. failover on provider errors: move to the other tier; the floor is re-checked at step 8.
	if (ctx.failedStatus && p.failover.on_status.includes(ctx.failedStatus)) {
		tier = cur === top ? cur - 1 : cur + 1;
		rule = `failover_${ctx.failedStatus}`;
		considered.push(rule);
	} else {
		// 2. engine advice, only when confident.
		if (advice.confidence >= p.engine_min_confidence) {
			if (advice.tier !== cur) { tier = advice.tier; rule = "engine_advice"; }
			considered.push(`engine_advice(t${advice.tier},c=${advice.confidence.toFixed(2)})`);
		} else considered.push(`engine_low_confidence(c=${advice.confidence.toFixed(2)})`);

		// 3. step-up on run signals.
		const s = p.step_up;
		const stepUpReasons: string[] = [];
		if (f.failedCommandsRecent >= s.failed_commands) stepUpReasons.push(`failed_commands=${f.failedCommandsRecent}`);
		if (f.failingTestRunsRecent >= s.failing_test_runs) stepUpReasons.push(`failing_tests=${f.failingTestRunsRecent}`);
		if (f.maxSameFileEdits >= s.same_file_edits) stepUpReasons.push(`same_file_edits=${f.maxSameFileEdits}`);
		if (f.turnsWithoutProgress >= s.turns_without_progress) stepUpReasons.push(`no_progress_turns=${f.turnsWithoutProgress}`);
		const stepUp = stepUpReasons.length > 0;
		if (stepUp) {
			if (cur < top) {
				tier = Math.max(tier, cur + 1);
				rule = `step_up(${stepUpReasons.join(",")})`;
			} else if (s.raise_effort_at_top_tier) {
				effort = EFFORT_UP[effort];
				tier = Math.max(tier, cur);
				rule = `step_up_effort(${stepUpReasons.join(",")})`;
			}
			considered.push(rule);
		}

		// 4. step-down: only after clean turns, and only when the cache is cold or the switch pays back fast.
		if (!stepUp && tier < cur) {
			const e = est(tier);
			const ok = ctx.first === true || st.cleanTurns >= p.step_down.clean_turns &&
				(!e.cacheWarm || (e.paybackCalls !== null && e.paybackCalls <= p.step_down.requires_cache_cold_or_payback_calls_at_most));
			if (ok) rule = rule === "engine_advice" ? "step_down(engine_advice)" : "step_down";
			else { tier = cur; rule = "step_down_blocked"; }
			considered.push(`step_down_check(clean=${st.cleanTurns},warm=${e.cacheWarm},payback=${e.paybackCalls})`);
		} else if (!stepUp && st.cleanTurns >= p.step_down.clean_turns && cur > 1 && advice.confidence < p.engine_min_confidence) {
			considered.push("step_down_not_advised");
		}

		// 5. latency target: a top-tier model that is persistently slower than the target steps down when nothing asks to stay up.
		const lat = ctx.medianLatencyMsByTier[cur];
		if (!stepUp && tier === cur && cur > 1 && lat !== undefined && lat > p.latency_target_ms_per_call) {
			tier = cur - 1;
			rule = `latency_target(median=${Math.round(lat)}ms)`;
			considered.push(rule);
		}
	}

	// 6. cost ceiling: once the task's reference spend passes the ceiling, use the cheapest tier.
	if (ctx.taskRefSpendUsd > p.cost_ceiling_usd_per_task && tier > 1) {
		tier = 1;
		rule = `cost_ceiling(${ctx.taskRefSpendUsd.toFixed(3)}>${p.cost_ceiling_usd_per_task})`;
		considered.push(rule);
	}

	// 7. no-switch: hold the current model when switching too often or the warm cache makes it too dear.
	if (tier !== cur && !ctx.first && !rule.startsWith("failover") && !rule.startsWith("step_up")) {
		const e = est(tier);
		if (st.callsSinceSwitch < p.no_switch.min_calls_between_switches) { tier = cur; rule = `no_switch(min_calls,${st.callsSinceSwitch})`; }
		else if (st.switches >= p.no_switch.max_switches_per_task) { tier = cur; rule = "no_switch(max_switches)"; }
		else if (e.cacheWarm && e.stayUsd > 0 && e.switchUsd / e.stayUsd > p.no_switch.max_warm_switch_penalty_ratio && !rule.startsWith("cost_ceiling")) {
			tier = cur; rule = `no_switch(warm_penalty=${(e.switchUsd / e.stayUsd).toFixed(1)}x)`;
		}
		if (rule.startsWith("no_switch")) considered.push(rule);
	}

	// 7b. quota cooldown: a tier whose provider recently answered 429/503 is skipped while it cools down.
	const down = ctx.unavailableTiers ?? [];
	if (down.includes(tier)) {
		const alt = Object.keys(p.tiers).map(Number).filter((t) => !down.includes(t)).sort((a, b) => b - a)[0];
		if (alt !== undefined) { tier = alt; rule = `quota_cooldown(t${alt})`; considered.push(rule); }
	}

	// 8. floor, applied last: nothing above (engine, task text, failover, ceiling) can go below it.
	const floor = floorFor(p, f.paths);
	if (tier < floor.tier) {
		tier = floor.tier;
		rule = `floor(${floor.matched.join(",")})`;
		considered.push(rule);
	}
	if (tier !== cur && rule === "stay") rule = "engine_advice";
	if (effort === st.effort && tier !== cur) effort = p.tiers[String(tier)].default_effort;
	return { tier, effort, rule, rules_considered: considered, switched: tier !== cur, floor };
}
