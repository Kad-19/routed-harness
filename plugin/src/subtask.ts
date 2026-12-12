// Routed harness: the second routing level. A sub-task runs in a fresh Pi process with a written spec
// instead of the parent's history, on the tier the policy picks (cheapest unless a floor applies).
// Written for this repository; the idea of spawning `pi --mode json -p --no-session` comes from Pi's
// own subagent extension example (examples/extensions/subagent), which is not copied here.
import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { Type } from "typebox";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { floorFor, type Policy } from "./policy.ts";
import { writeRecord, type CallRecord } from "./trace.ts";
import { usageCost, priceOf } from "./economics.ts";

function piInvocation(args: string[]) {
	const script = process.argv[1];
	if (script && existsSync(script)) return { cmd: process.execPath, args: [script, ...args] };
	return { cmd: "pi", args };
}

export function buildSpec(p: { goal: string; known: string; files: string[]; done_when: string }): string {
	return [
		"You are a sub-agent working in the same repository and working directory as your parent agent.",
		"You do NOT see the parent's conversation. Everything you need is in this spec.",
		"",
		`GOAL: ${p.goal}`,
		`WHAT THE PARENT ALREADY KNOWS (do not rediscover it): ${p.known || "(nothing yet)"}`,
		`FILES TO START FROM: ${p.files.length ? p.files.join(", ") : "(none given)"}`,
		`DONE WHEN: ${p.done_when}`,
		"",
		"Report back in under 300 words: what you found or changed, with file paths and line numbers.",
		"Do not modify files unless the goal asks you to.",
	].join("\n");
}

export function registerSubtaskTool(pi: ExtensionAPI, policy: Policy, h: { sid: () => string; taskId: string | null; onCalls: (c: CallRecord[]) => void }) {
	let used = 0;
	pi.registerTool({
		name: "delegate_subtask",
		label: "Delegate sub-task",
		description: "Hand a self-contained piece of work (for example: find where X is defined, summarise how Y works, run and diagnose the tests for Z) to a fresh sub-agent with a written spec. Cheaper than doing it in this long conversation. Returns the sub-agent's short report.",
		parameters: Type.Object({
			goal: Type.String({ description: "What the sub-agent must achieve" }),
			known: Type.String({ description: "Facts you already know that it should not rediscover" }),
			files: Type.Array(Type.String(), { description: "Files or directories to start from" }),
			done_when: Type.String({ description: "How the sub-agent knows it is finished" }),
		}),
		async execute(_id, params: any, signal) {
			if (used >= policy.subtasks.max_per_task) {
				return { content: [{ type: "text", text: `Sub-task limit (${policy.subtasks.max_per_task}) reached; do this work directly.` }], details: {} };
			}
			used++;
			const floor = floorFor(policy, [...params.files, params.goal]);
			const tier = Math.max(policy.subtasks.tier, floor.tier);
			const t = policy.tiers[String(tier)];
			const spec = buildSpec(params);
			const started = Date.now();
			writeRecord(h.sid(), {
				type: "decision", v: 1, level: "subtask", ts: new Date().toISOString(), session: h.sid(), task_id: h.taskId,
				policy_version: policy.version,
				engine: { name: "policy:subtasks", inputs: { spec_chars: spec.length, files: params.files }, output: { tier: policy.subtasks.tier } },
				rule: floor.tier > policy.subtasks.tier ? `floor(${floor.matched.join(",")})` : "subtask_tier",
				to: { tier, model: `${t.provider}/${t.model}`, effort: t.default_effort }, floor,
				context_given: "written spec only (goal, known facts, files, done-when); no parent history",
				lost_at_switch: ["the parent's full history, tool outputs and thinking: the child sees only the spec", "no shared prompt cache: the child starts cold on its own (small) prefix"],
				estimates: { note: "child starts cold by construction; cost = its own small prefix, not the parent's", spec_tokens_est: Math.ceil(spec.length / 4) },
				spec,
			});
			const inv = piInvocation(["--mode", "json", "-p", "--no-session", "--provider", t.provider, "--model", t.model, "--thinking", t.default_effort, spec]);
			const childCalls: CallRecord[] = [];
			let finalText = "";
			const code: number | null = await new Promise((resolve) => {
				const proc = spawn(inv.cmd, inv.args, {
					cwd: process.cwd(), stdio: ["ignore", "pipe", "pipe"],
					env: { ...process.env, ROUTER_LEVEL: "subtask", ROUTER_PARENT_SESSION: h.sid() },
				});
				const timer = setTimeout(() => proc.kill("SIGTERM"), policy.subtasks.timeout_seconds * 1000);
				signal?.addEventListener("abort", () => proc.kill("SIGTERM"));
				let buf = "";
				proc.stdout.on("data", (d) => {
					buf += d.toString();
					let i;
					while ((i = buf.indexOf("\n")) >= 0) {
						const line = buf.slice(0, i); buf = buf.slice(i + 1);
						try {
							const ev = JSON.parse(line);
							const m = ev?.message;
							if (ev?.type === "message_end" && m?.role === "assistant") {
								const u = { input: m.usage?.input ?? 0, output: m.usage?.output ?? 0, cacheRead: m.usage?.cacheRead ?? 0, cacheWrite: m.usage?.cacheWrite ?? 0 };
								childCalls.push({ tier, provider: m.provider, model: m.model, refModel: t.reference_price_model, usage: u, latencyMs: 0, switched: false, level: "subtask" });
								const txt = (m.content ?? []).filter((b: any) => b.type === "text").map((b: any) => b.text).join("\n");
								if (txt) finalText = txt;
							}
						} catch { /* diagnostics */ }
					}
				});
				proc.on("close", (c) => { clearTimeout(timer); resolve(c); });
				proc.on("error", () => { clearTimeout(timer); resolve(-1); });
			});
			h.onCalls(childCalls);
			const ref = childCalls.reduce((a, c) => a + usageCost(priceOf(policy, c.refModel), c.usage).total, 0);
			writeRecord(h.sid(), {
				type: "subtask_result", ts: new Date().toISOString(), session: h.sid(), task_id: h.taskId, exit_code: code,
				calls: childCalls.length, usage: childCalls.map((c) => c.usage), cost_reference_usd: ref, wall_ms: Date.now() - started,
			});
			return { content: [{ type: "text", text: finalText || `Sub-agent ended (exit ${code}) without a report.` }], details: { calls: childCalls.length, tier } };
		},
	});
}
