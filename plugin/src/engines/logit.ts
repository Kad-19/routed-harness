// Engine "logit": a small logistic model over session features. No LLM. Written for this repository.
// The weights are HAND-SET (not fitted to data): see KNOWN_GAPS.md. P(needs strong model) -> tier.
import type { Engine } from "./types.ts";

const W = {
	bias: -1.2,
	failedCommandsRecent: 0.55,
	failingTestRunsRecent: 0.8,
	maxSameFileEdits: 0.25,
	turnsWithoutProgress: 0.12,
	taskKeywords: 0.45,
	prefixK: 0.004, // per 1k tokens of prefix
	firstTurn: 0.3,
};

export const logitEngine: Engine = {
	name: "logit",
	usesLLM: false,
	suggest(f, { maxTier }) {
		const z = W.bias +
			W.failedCommandsRecent * f.failedCommandsRecent +
			W.failingTestRunsRecent * f.failingTestRunsRecent +
			W.maxSameFileEdits * f.maxSameFileEdits +
			W.turnsWithoutProgress * Math.min(f.turnsWithoutProgress, 15) +
			W.taskKeywords * f.taskKeywords.length +
			W.prefixK * (f.prefixTokensEst / 1000) +
			(f.turn === 0 ? W.firstTurn : 0);
		const p = 1 / (1 + Math.exp(-z));
		const tier = p >= 0.5 ? maxTier : 1;
		return { tier, effort: "medium", confidence: Math.max(p, 1 - p), why: `P(strong)=${p.toFixed(2)} z=${z.toFixed(2)}` };
	},
};
