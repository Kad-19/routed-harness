// Engine "rules": hand-written thresholds on session features. No LLM. Written for this repository.
import type { Engine } from "./types.ts";

export const rulesEngine: Engine = {
	name: "rules",
	usesLLM: false,
	suggest(f, { currentTier, maxTier }) {
		// First call: judge from the task text alone.
		if (f.turn === 0) {
			if (f.taskKeywords.length >= 2 || f.taskChars > 6000)
				return { tier: maxTier, effort: "medium", confidence: 0.65, why: `hard task words ${f.taskKeywords.join("/")} or long task (${f.taskChars} chars)` };
			return { tier: 1, effort: "medium", confidence: 0.7, why: "routine-looking task: start cheap" };
		}
		// Mid-session: trouble suggests the strong model; steady progress suggests the cheap one.
		if (f.failedCommandsRecent + f.failingTestRunsRecent >= 2)
			return { tier: maxTier, effort: "medium", confidence: 0.75, why: `${f.failedCommandsRecent} failed commands, ${f.failingTestRunsRecent} failing test runs recently` };
		if (f.editsTotal > 0 && f.failedCommandsRecent === 0 && f.turnsWithoutProgress <= 2)
			return { tier: 1, effort: "medium", confidence: 0.62, why: "edits landing with no recent failures" };
		return { tier: currentTier, effort: "medium", confidence: 0.5, why: "no clear signal: keep current" };
	},
};
