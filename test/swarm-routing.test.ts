import { expect, test } from "bun:test";
import { codex, fixture, preview } from "./usage-task-fixture.ts";

const swarmPrompt = `The user explicitly invoked the "swarm" skill. Follow the instructions in <skill-instruction> as binding for this request, while respecting higher-priority instructions.

<skill-instruction name="swarm" location="/skills/swarm/SKILL.md">
Run the independent units.
</skill-instruction>

<user-request>
Port the parsers
</user-request>`;

test("only an expanded swarm limits task dispatch, including inherited and mixed batches", async () => {
	const f = fixture(["cpa/gpt-6-luna-fast", "cpa/claude-haiku-5-5", codex]);
	f.quick(["cpa/gpt-6-luna-fast", "cpa/claude-haiku-5-5"]);
	const broad = { category: "unspecified-high" };
	await f.prompt("compare swarm with other skills");
	expect(await f.start(broad)).toBeUndefined();
	await f.prompt(swarmPrompt);
	await f.prompt("", true);
	for (const job of [broad, { subagent_type: "explore" }, { category: "quick", model: codex },
		{ category: "quick", tasks: [{ prompt: "a" }, broad] }, { model: codex, tasks: [{ category: "quick" }] }])
		expect(await f.start(job)).toMatchObject({ block: true });
	expect(await f.start({ category: "quick", tasks: [{ prompt: "a" }, { prompt: "b" }] })).toBeUndefined();
	f.emit("tool_result", "first");
	await f.prompt("ordinary task");
	expect(await f.start(broad)).toBeUndefined();
	await f.prompt(swarmPrompt);
	f.emit("session_abort", "first");
	expect(await f.start(broad)).toBeUndefined();
});

test("a mixed native quick chain blocks the swarm, not the next ordinary task", async () => {
	const luna = "cpa/gpt-6-luna-fast";
	const f = fixture([codex, luna]);
	const resolve = await preview(f, [codex, luna]);
	expect(resolve().quick).toBe(codex);
	await f.prompt(swarmPrompt);
	expect(await f.start({ category: "quick" })).toMatchObject({ block: true });
	expect(resolve().quick).toBe(codex);
	f.emit("agent_settled", "first");
	expect(resolve().quick).toBe(codex);
	expect(await f.start({ category: "deep" })).toBeUndefined();
});

test("a swarm cannot dispatch a nominally quick task if only large models are available", async () => {
	const f = fixture([codex, "cpa/claude-opus-5-6"]);
	f.quick([codex]);
	await f.prompt(swarmPrompt);
	expect(await f.start({ category: "quick" })).toMatchObject({ block: true });
});
