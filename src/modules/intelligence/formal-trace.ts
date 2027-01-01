/** Reads the actions of a TLC-style counterexample: `cancel`, `settle(1)`. The initial state is not an action. */
export function traceSteps(output: string): string[] {
	return [...output.matchAll(/^State (\d+): <(.+)>$/gm)].flatMap(([, state, label = ""]) =>
		state === "1" ? [] : [label.replace(/ line \d+, col \d+ to line \d+, col \d+ of module \w+$/, "").replace(/\(\)(?= |$)/, "")]);
}
