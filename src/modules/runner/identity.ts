import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { readFileSync, realpathSync, statSync } from "node:fs";
import { isAbsolute, relative, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { shellQuote } from "../../shared/shell.ts";

export class DeliveryError extends Error {}

const script = fileURLToPath(new URL("./tree.cjs", import.meta.url));

export function remoteTree(): string {
	return `PATH="$HOME/.bun/bin:$PATH" bun -e ${shellQuote(readFileSync(script, "utf8"))}`;
}

export function localTree(cwd: string): string {
	return execFileSync(process.execPath, [script], { cwd, encoding: "utf8", timeout: 30_000 }).trim();
}

export function frozenCheck(cwd: string, file: string) {
	const path = realpathSync(file);
	const rel = relative(realpathSync(cwd), path);
	if (!path.endsWith(".mjs") || (!isAbsolute(rel) && !rel.startsWith(`..${sep}`)) ||
		!statSync(path).isFile() || statSync(path).size > 1024 * 1024) {
		throw new DeliveryError("Use a coordinator-owned .mjs evaluator outside the worker repository (at most 1 MiB)");
	}
	return { path, digest: createHash("sha256").update(readFileSync(path)).digest("hex") };
}
