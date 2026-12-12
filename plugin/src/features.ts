// Routed harness: session features and run signals, read from the conversation Pi is about to send.
// Written for this repository. Pure functions: the same messages always give the same features.

export interface Features {
	turn: number;                 // assistant responses so far
	prefixTokensEst: number;      // estimated prompt size of the next request
	lastReportedPromptTokens: number; // input + cacheRead + cacheWrite of the last response
	newTokensSinceLastCall: number;
	failedCommandsRecent: number; // failed tool results (bash non-zero / tool error) in the window
	failingTestRunsRecent: number;// test commands in the window whose output reports failures
	maxSameFileEdits: number;     // most edits to one file in the whole session
	turnsWithoutProgress: number; // assistant turns since the last successful edit/write
	editsTotal: number;
	taskChars: number;
	taskKeywords: string[];       // difficulty words found in the first user message
	paths: string[];              // file paths named by the task or touched by tools
	lastToolError: boolean;
}

const HARD_WORDS = ["race", "concurren", "deadlock", "async", "thread", "regression", "refactor", "performance", "memory leak", "security", "migration", "parser", "unicode", "timezone", "flaky"];
const TEST_CMD = /\b(pytest|tox|nox|unittest|npm (run )?test|yarn test|go test|cargo test|jest|mocha|make test)\b/;
const TEST_FAIL = /(\d+ failed|FAILED|AssertionError|Traceback \(most recent call last\)|ERRORS?\b|error:|FAIL\b)/;
const PATH_RE = /(?:^|[\s"'`(])((?:[\w.-]+\/)+[\w.-]+\.\w{1,6})/g;

function textOf(content: any): string {
	if (typeof content === "string") return content;
	if (!Array.isArray(content)) return "";
	return content.map((b: any) => (b?.type === "text" ? b.text : "")).join("\n");
}

export function approxTokens(chars: number): number {
	return Math.ceil(chars / 4);
}

export function extractFeatures(messages: readonly any[], windowTurns: number): Features {
	const firstUser = messages.find((m) => m.role === "user");
	const task = textOf(firstUser?.content ?? "");
	const taskLower = task.toLowerCase();
	const paths = new Set<string>();
	for (const m of task.matchAll(PATH_RE)) paths.add(m[1]);

	// index tool calls so results can be matched to their commands
	const callArgs = new Map<string, { name: string; args: any }>();
	let turn = 0;
	let lastAssistantIdx = -1;
	let lastPromptTokens = 0;
	const editCounts = new Map<string, number>();
	let editsTotal = 0;
	let lastEditTurn = 0;
	const failedAtTurn: number[] = [];
	const testFailAtTurn: number[] = [];
	let lastToolError = false;

	messages.forEach((m, i) => {
		if (m.role === "assistant") {
			turn++;
			lastAssistantIdx = i;
			const u = m.usage;
			if (u) lastPromptTokens = (u.input ?? 0) + (u.cacheRead ?? 0) + (u.cacheWrite ?? 0);
			for (const b of m.content ?? []) {
				if (b?.type === "toolCall") {
					callArgs.set(b.id, { name: b.name, args: b.arguments ?? {} });
					const a = b.arguments ?? {};
					const p = a.path ?? a.file_path ?? a.filePath;
					if (typeof p === "string") paths.add(p);
					if (typeof a.command === "string") for (const mm of a.command.matchAll(PATH_RE)) paths.add(mm[1]);
				}
			}
		} else if (m.role === "toolResult") {
			const call = callArgs.get(m.toolCallId);
			const out = textOf(m.content);
			const name = m.toolName ?? call?.name;
			lastToolError = !!m.isError;
			if ((name === "edit" || name === "write") && !m.isError) {
				const p = call?.args?.path ?? call?.args?.file_path ?? "?";
				editCounts.set(p, (editCounts.get(p) ?? 0) + 1);
				editsTotal++;
				lastEditTurn = turn;
			}
			if (name === "bash") {
				const cmd = String(call?.args?.command ?? "");
				const exitFail = m.isError || /exit code[: ]+[1-9]|Command exited with code [1-9]/i.test(out);
				if (exitFail) failedAtTurn.push(turn);
				if (TEST_CMD.test(cmd) && TEST_FAIL.test(out)) testFailAtTurn.push(turn);
			} else if (m.isError) failedAtTurn.push(turn);
		}
	});

	const since = (arr: number[]) => arr.filter((t) => t > turn - windowTurns).length;
	let newChars = 0;
	for (let i = lastAssistantIdx + 1; i < messages.length; i++) newChars += JSON.stringify(messages[i].content ?? "").length;
	let allChars = 0;
	for (const m of messages) allChars += JSON.stringify(m.content ?? "").length;
	const newTokens = approxTokens(newChars);
	const prefixEst = lastPromptTokens > 0 ? lastPromptTokens + newTokens : approxTokens(allChars);

	return {
		turn,
		prefixTokensEst: prefixEst,
		lastReportedPromptTokens: lastPromptTokens,
		newTokensSinceLastCall: lastPromptTokens > 0 ? newTokens : prefixEst,
		failedCommandsRecent: since(failedAtTurn),
		failingTestRunsRecent: since(testFailAtTurn),
		maxSameFileEdits: Math.max(0, ...editCounts.values()),
		turnsWithoutProgress: turn - lastEditTurn,
		editsTotal,
		taskChars: task.length,
		taskKeywords: HARD_WORDS.filter((w) => taskLower.includes(w)),
		paths: [...paths],
		lastToolError,
	};
}
