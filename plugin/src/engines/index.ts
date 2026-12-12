// Engine registry: swap engines by name (policy "engine" field or ROUTER_ENGINE env) with no policy change.
import type { Engine } from "./types.ts";
import { rulesEngine } from "./rules.ts";
import { logitEngine } from "./logit.ts";

export const ENGINES: Record<string, Engine> = { rules: rulesEngine, logit: logitEngine };

export function getEngine(name: string): Engine {
	const e = ENGINES[name];
	if (!e) throw new Error(`routed-harness: unknown engine "${name}" (have: ${Object.keys(ENGINES).join(", ")})`);
	return e;
}
