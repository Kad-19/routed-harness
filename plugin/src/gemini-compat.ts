// Routed harness: the ONE place the plugin edits a provider request outside a sub-task. Written for this repository.
//
// Finding (Pi 1.10.0 + Gemini 3.x, reproduced by tests/setmodel/run.sh): after a switch, Pi strips the
// previous model's thought signatures (pi-ai api/google-shared.js resolveThoughtSignature), and Gemini 3
// then rejects the request with HTTP 400 "Function call is missing a thought_signature in functionCall
// parts". Google's documented escape hatch for function calls that came from another model is the dummy
// signature "skip_thought_signature_validator". We add it ONLY to functionCall parts that have no signature,
// ONLY on requests to Gemini models. The edit is deterministic (same history -> same bytes), so it does not
// break the prompt cache of later calls on the same model.
export const DUMMY_SIGNATURE = "skip_thought_signature_validator";

export function patchGeminiPayload(payload: any): { payload: any; patched: number } {
	const contents = payload?.contents;
	if (!Array.isArray(contents)) return { payload, patched: 0 };
	let patched = 0;
	const out = contents.map((c: any) => {
		if (c?.role !== "model" || !Array.isArray(c.parts)) return c;
		let changed = false;
		const parts = c.parts.map((p: any) => {
			if (p?.functionCall && !p.thoughtSignature) { changed = true; patched++; return { ...p, thoughtSignature: DUMMY_SIGNATURE }; }
			return p;
		});
		return changed ? { ...c, parts } : c;
	});
	return patched ? { payload: { ...payload, contents: out }, patched } : { payload, patched: 0 };
}
