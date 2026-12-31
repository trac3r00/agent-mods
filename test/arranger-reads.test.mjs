import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, test } from "node:test";
import { RemotePaneArranger } from "../src/modules/herdr/arranger.ts";

const dirs = [];
afterEach(() => { for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true }); });

const turn = () => new Promise((resolve) => setImmediate(resolve));

function window(count, read) {
	const dir = mkdtempSync(join(tmpdir(), "arranger-reads-"));
	dirs.push(dir);
	const seen = { asked: [], renamed: [], open: 0, most: 0 };
	const exec = async (program, args) => {
		if (program === "app" && args[0] === "ls") return JSON.stringify({ spaces: Array.from({ length: count }, (_, i) => ({ id: `s${i}`, name: "old", tabs: [{ id: `tab${i}`, terminals: [{ pane: `p${i}`, terminal: `far/t${i}` }] }] })) });
		if (program === "app") {
			seen.renamed.push(JSON.parse(args[2]).name);
			return "{}";
		}
		seen.asked.push(args[1]);
		seen.most = Math.max(seen.most, ++seen.open);
		try {
			return await read(args[1]);
		} finally {
			seen.open--;
		}
	};
	const arranger = new RemotePaneArranger(dir, { exec, hasApp: () => true, lease: () => true });
	return { arranger, seen, names: () => JSON.parse(readFileSync(join(dir, "herdr", "space-names.json"), "utf8")) };
}

const live = (terminal) => JSON.stringify({ address: terminal, state: "live", labels: { "omo.space.name": terminal } });

test("labels are read several at a time, never more than eight", async () => {
	const { arranger, seen } = window(20, async (terminal) => { await turn(); return live(terminal); });
	await arranger.tick();
	assert.equal(seen.asked.length, 20);
	assert.equal(seen.most, 8);
});

test("spaces are renamed in window order whatever order the replies arrive in", async () => {
	const { arranger, seen } = window(6, async (terminal) => {
		for (let turns = 6 - Number(terminal.at(-1)); turns > 0; turns--) await turn();
		return live(terminal);
	});
	await arranger.tick();
	assert.deepEqual(seen.renamed, Array.from({ length: 6 }, (_, i) => `far/t${i}`));
});

test("an unreachable machine fails the tick without asking for the terminals still waiting", async () => {
	let down = true;
	const { arranger, seen } = window(20, async (terminal) => {
		await turn();
		if (down) throw new Error("connection dropped");
		return live(terminal);
	});
	await assert.rejects(arranger.tick(), /connection dropped/);
	assert.equal(seen.asked.length, 8);
	down = false;
	await arranger.tick();
	assert.equal(seen.renamed.length, 20);
});

test("a late rejection drains its batch and applies only the successful prefix", async () => {
	const { arranger, seen } = window(20, async terminal => {
		if (terminal === "far/t2") {
			await turn();
			throw new Error("disconnected");
		}
		return live(terminal);
	});
	await assert.rejects(arranger.tick(), /disconnected/);
	assert.equal(seen.open, 0);
	assert.equal(seen.asked.length, 8);
	assert.deepEqual(seen.renamed, ["far/t0", "far/t1"]);
});
