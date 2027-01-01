/** The counterexamples of one model in this run, as action names. Empty on a clean run. */
export function tracesFor(model: string, env: NodeJS.ProcessEnv = process.env): string[][] {
	const rows = JSON.parse(env.UNIFIED_TLA_TRACES || "[]") as Array<{ model: string; steps: string[] }>;
	return rows.filter((row) => row.model === model).map(({ steps }) => steps);
}

/**
 * Runs one schedule against a real implementation. Every invariant is checked before the first
 * step and after each one. A step without a driver action is an error, never a skip.
 */
export async function drive(
	steps: readonly string[],
	actions: Readonly<Record<string, () => unknown>>,
	invariants: Readonly<Record<string, () => boolean | Promise<boolean>>>,
): Promise<void> {
	if (!steps.length || !Object.keys(invariants).length) throw new Error("A replay needs steps and invariants");
	const hold = async (when: string) => {
		for (const [name, holds] of Object.entries(invariants)) {
			if (!await holds()) throw new Error(`${name} is violated ${when}`);
		}
	};
	await hold("initially");
	for (const [index, step] of steps.entries()) {
		const action = Object.hasOwn(actions, step) ? actions[step] : undefined;
		if (!action) throw new Error(`No driver action for step ${index + 1}: ${step}`);
		await action();
		await hold(`after step ${index + 1} (${step})`);
	}
}
