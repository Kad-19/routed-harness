// Pacer: loaded in ALL three configurations (A, B, Best) by the Harbor adapter. Written for this repository.
// Free tiers allow ~15 requests/minute per model, so it holds each provider request until at least
// PACER_MIN_GAP_MS has passed since the previous one. It also measures each call's latency from the
// moment the request is actually sent (after any pacing wait) to the end of the response, and writes
// one line per call to /logs/agent/pacer.jsonl. RESULTS.md takes median latency per LLM call from here.
import { appendFileSync, existsSync, mkdirSync } from "node:fs";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";

export default function pacer(pi: ExtensionAPI) {
	const gap = Number(process.env.PACER_MIN_GAP_MS ?? 5000);
	const dir = existsSync("/logs/agent") ? "/logs/agent" : null;
	if (dir) mkdirSync(dir, { recursive: true });
	let last = 0;
	let sentAt = 0;
	let waited = 0;
	let seq = 0;
	pi.on("before_provider_request", async () => {
		const wait = last + gap - Date.now();
		waited = Math.max(0, wait);
		if (wait > 0) await new Promise((r) => setTimeout(r, wait));
		last = sentAt = Date.now();
	});
	pi.on("message_end", async (event: any) => {
		const m = event.message;
		if (m?.role !== "assistant" || !dir) return;
		const end = Date.now();
		appendFileSync(`${dir}/pacer.jsonl`, JSON.stringify({
			seq: seq++, provider: m.provider, model: m.model, stop_reason: m.stopReason,
			sent_at: sentAt || null, ended_at: end, latency_ms: sentAt ? end - sentAt : null, waited_ms: waited,
			usage: m.usage ? { input: m.usage.input, output: m.usage.output, cacheRead: m.usage.cacheRead, cacheWrite: m.usage.cacheWrite } : null,
		}) + "\n");
		sentAt = 0;
	});
}
