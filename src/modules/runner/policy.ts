import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { extensionPackageRoot } from "../../shared/paths.ts";

interface RunnerPolicy {
	readonly probeFleet: <T, R>(runners: readonly T[], probe: (runner: T) => Promise<R>) => Promise<R[]>;
	readonly runnerArgs: readonly string[];
	readonly runnerScope: string;
	readonly runnerInstructions: string;
	readonly runnerSetup: string;
	readonly runnerCheck: string;
}

let policy: Promise<RunnerPolicy> | undefined;

export function runnerPolicy(): Promise<RunnerPolicy> {
	const file = join(extensionPackageRoot(), "skills", "orchestrations", "scripts", "runner-policy.mjs");
	return policy ??= import(pathToFileURL(file).href);
}

export async function describeRunnerPolicy(): Promise<string> {
	const { runnerScope, runnerInstructions } = await runnerPolicy();
	return `runner: ${runnerScope.split(",").join(" -> ")}\n${runnerInstructions}`;
}
