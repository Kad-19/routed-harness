// Test extension: does pi.setModel() during an agent run take effect at the NEXT LLM call?
// After the first tool finishes (mid-run, before the next request of the same turn), switch model.
// Run: tests/setmodel/run.sh   (writes tests/setmodel/RESULT.txt)
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { appendFileSync } from "node:fs";

export default function (pi: ExtensionAPI) {
	let switched = false;
	const log = process.env.SETMODEL_LOG ?? "/tmp/setmodel.log";
	pi.on("tool_execution_end", async (_e, ctx) => {
		if (switched) return;
		switched = true;
		const target = ctx.modelRegistry.find(process.env.SETMODEL_TO_PROVIDER!, process.env.SETMODEL_TO_MODEL!);
		const ok = target ? await pi.setModel(target) : false;
		appendFileSync(log, `setModel(${process.env.SETMODEL_TO_PROVIDER}/${process.env.SETMODEL_TO_MODEL}) called after first tool, returned ${ok}, at ${new Date().toISOString()}\n`);
	});
	pi.on("before_provider_request", async (event: any, ctx) => {
		appendFileSync(log, `provider request: ctx.model=${ctx.model?.provider}/${ctx.model?.id} payload.model=${event.payload?.model ?? "(in URL)"}\n`);
	});
	pi.on("message_end", async (event: any) => {
		const m = event.message;
		if (m?.role === "assistant") appendFileSync(log, `assistant message answered by ${m.provider}/${m.model} stop=${m.stopReason}\n`);
	});
}
