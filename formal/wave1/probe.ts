#!/usr/bin/env bun
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { checkModel } from "../../src/modules/intelligence/formal.ts";
import { HostSlot } from "../../src/modules/intelligence/formal-slot.ts";
import { faults } from "./faults.ts";

const project = join(import.meta.dir, "../..");
const slot = new HostSlot({ waitMs: 60_000 });
const root = mkdtempSync(join(tmpdir(), "wave1-probe-"));
let failed = 0;
try {
	const busy = await slot.acquire();
	if (busy) throw new Error(`deferred: ${busy}`);
	for (const [model, mutants] of Object.entries(faults)) {
		const source = readFileSync(join(project, model), "utf8");
		const file = basename(model);
		const check = async (text: string) => {
			writeFileSync(join(root, file), text);
			return checkModel(file, { root });
		};
		const safe = await check(source);
		if (safe.status !== "bounded") failed++;
		console.log(JSON.stringify({ model, status: safe.status, detail: safe.detail }));
		for (const [fault, { remove, put = "", breaks }] of Object.entries(mutants)) {
			if (source.split(remove).length !== 2) throw new Error(`${model}: ${fault} does not match one place`);
			const result = await check(source.replace(remove, () => put));
			const found = result.status === "violation" && result.detail.includes(`Invariant ${breaks} is violated`);
			if (!found) failed++;
			console.log(JSON.stringify({ fault, status: result.status, found, steps: result.steps, ...(!found && { detail: result.detail }) }));
		}
	}
} finally {
	slot.release();
	rmSync(root, { recursive: true, force: true });
}
if (failed) {
	console.error(`${failed} probes failed`);
	process.exitCode = 1;
}
