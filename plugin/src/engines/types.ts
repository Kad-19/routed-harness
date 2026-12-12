// Routed harness: the one interface every decision engine implements. Written for this repository.
import type { Features } from "../features.ts";

export type Effort = "off" | "minimal" | "low" | "medium" | "high" | "xhigh" | "max";

/** An engine's answer is advice: a tier, an effort and a confidence. The policy decides. */
export interface EngineAdvice {
	tier: number;
	effort: Effort;
	confidence: number; // 0..1
	why: string;
}

export interface Engine {
	name: string;
	usesLLM: boolean;
	suggest(features: Features, ctx: { currentTier: number; maxTier: number }): EngineAdvice | Promise<EngineAdvice>;
}
