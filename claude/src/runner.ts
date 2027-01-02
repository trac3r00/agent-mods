import { linkSync, lstatSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { createInterface } from "node:readline";
import { isSelf, runnerConfigPath } from "../skills/orchestrations/scripts/config.mjs";

const later = "Run agent-mods claude runner setup wizard to set up a runner later.";

function connect(alias: string): number {
	if (!/^[a-z0-9_][a-z0-9_-]*(?:\.[a-z0-9_-]+)*$/i.test(alias) ||
		/^(?:local|skip|localhost|.*\.localhost|(?:0x[\da-f]+|\d+)(?:\.(?:0x[\da-f]+|\d+))*)$/i.test(alias) || isSelf(alias)) {
		console.error("Use a trusted remote SSH alias, not a local name, address, user@host or SSH options.");
		return 2;
	}
	const path = runnerConfigPath();
	const dir = dirname(path);
	mkdirSync(dir, { recursive: true, mode: 0o700 });
	const scratch = mkdtempSync(join(dir, ".runner-"));
	try {
		const file = join(scratch, "config");
		writeFileSync(file, `${JSON.stringify({ runners: [{ name: alias, host: alias }] }, null, 2)}\n`, { mode: 0o600 });
		linkSync(file, path);
	} catch (error) {
		if (!(error instanceof Error && "code" in error && error.code === "EEXIST")) throw error;
		console.error(`Runner config already exists. Review ${path} to make changes; nothing was replaced.`);
		return 1;
	} finally {
		rmSync(scratch, { recursive: true, force: true });
	}
	console.log(`Registered SSH alias ${alias} in ${path}. No connection was made.`);
	console.log("Next, use /mods:orchestrations in Claude Code to check runner availability before dispatch.");
	return 0;
}

export async function runnerWizard(automatic: boolean): Promise<number> {
	if (!process.stdin.isTTY || !process.stdout.isTTY || process.env.AGENT_MODS_NONINTERACTIVE === "1") {
		if (automatic) return 0;
		console.error("Use an interactive terminal or run: agent-mods claude runner setup connect ssh ALIAS");
		return 2;
	}
	const path = runnerConfigPath();
	if (lstatSync(path, { throwIfNoEntry: false })) {
		if (automatic) return 0;
		console.error(`Runner config already exists. Review ${path} to make changes; nothing was replaced.`);
		return 1;
	}
	const lines = createInterface({ input: process.stdin, terminal: false });
	try {
		const answers = lines[Symbol.asyncIterator]();
		process.stdout.write("Optional runner: [1] local only (default), [2] SSH to a trusted host or existing PVE guest: ");
		const choice = (await answers.next()).value?.trim().toLowerCase();
		if (choice === "2" || choice === "ssh" || choice === "pve") {
			process.stdout.write("Trusted SSH alias only (blank to skip; no connection will be made): ");
			const alias = (await answers.next()).value?.trim();
			if (alias) return connect(alias);
		}
		console.log(`Staying local. ${later}`);
		return 0;
	} finally {
		lines.close();
	}
}

export function runnerSetup(args: readonly string[]): number | Promise<number> {
	const [setup, command, transport, alias] = args;
	if (setup === "setup" && command === "wizard" && args.length === 2) return runnerWizard(false);
	if (setup === "setup" && command === "connect" && transport === "ssh" && alias && args.length === 4) return connect(alias);
	console.error("Usage: agent-mods claude runner setup wizard | agent-mods claude runner setup connect ssh ALIAS");
	return 2;
}
