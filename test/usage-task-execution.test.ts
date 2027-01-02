import { afterEach, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Hub } from "../src/hub/hub.ts";
import usageModule from "../src/modules/usage/index.ts";
import { UsageStore } from "../src/modules/usage/store.ts";
import { engineEntry } from "../src/shared/engine.ts";
import { omoAiRootFrom } from "../src/shared/paths.ts";

const engine = realpathSync(join(import.meta.dir, "../.host/senpi"));
const root = omoAiRootFrom(join(engine, "package.json"));
if (!root) throw new Error("No OmO package alongside the linked engine");
const { createTaskComponent } = await import(join(root, "plugin/extensions/omo-task.js"));
const host = await import(engineEntry(engine));
const { runToolCall } = await import(Bun.resolveSync("@earendil-works/pi-agent-core", engine));
const go = "opencode-go/kimi";
const api = "openai/gpt-6";
const alternate = "cursor/agent";
const small = "cpa/gpt-6-luna-fast";
const dirs: string[] = [];
afterEach(() => {
	for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

async function fixture(available = [go, api, alternate], capped = true, quick = [small]) {
	const cwd = mkdtempSync(join(tmpdir(), "usage-execute-"));
	dirs.push(cwd);
	const store = new UsageStore(cwd);
	const models = [...new Set([go, api, alternate, ...available])].map((key) => {
		const [provider, id] = key.split("/");
		return { provider, id, name: key };
	});
	const registry = new host.ModelRegistry({
		getModels: () => models, hasAvailabilitySnapshot: () => true,
		getAvailableSnapshot: () => models.filter((m) => available.includes(m.name)),
		getModel: (provider: string, id: string) => models.find((m) => m.provider === provider && m.id === id),
	});
	type Handler = (event: never, ctx: never) => unknown;
	const handlers = new Map<string, Handler[]>();
	const noop = () => undefined;
	Reflect.apply(usageModule, undefined, [{
		registerCommand: noop,
		on(name: string, handler: Handler) {
			const list = handlers.get(name) ?? [];
			list.push(handler);
			handlers.set(name, list);
		},
	}, new Hub(0)]);
	const extension = { path: "usage", handlers, sourceInfo: { source: "local" }, tools: new Map() };
	function session(id: string) {
		const instance = new host.ExtensionRunner([extension], host.createExtensionRuntime(), cwd, { getSessionId: () => id }, registry);
		instance.bindCore({ getActiveTools: () => ["task"] }, {
			getAgentDir: () => cwd, isProjectTrusted: () => false, isIdle: () => false, getSignal: noop,
			getModel: () => registry.find("cursor", "agent"), getServiceTier: noop,
			sessionSettings: instance.createContext().sessionSettings,
		});
		return instance;
	}
	const runner = session("fixture");
	const ctx = runner.createContext();
	await ctx.sessionSettings.setModelFallbackEnabled(true);
	await ctx.sessionSettings.setFallbackChain(go, [`${alternate}:medium`]);
	const launches: { model: string; variant?: string }[] = [];
	const record = () => ({
		async start(spec: { model: string; variant?: string }) {
			launches.push({ model: spec.model, variant: spec.variant });
			throw new Error("Offline fixture: stop before child creation");
		},
	});
	const config = {
		task: {
			state_dir: join(cwd, "state"), default_execution_mode: "in-process", max_depth: 4, default_concurrency: 2, global_concurrency: 2,
			team: { max_members: 8, max_parallel_members: 4, max_wall_clock_minutes: 120 }, wait: { min_ms: 5000, default_ms: 60000, max_ms: 600000 },
			ttl_ms: 86400000, resident_idle_timeout_ms: 900000, residency_max_children: 8, isolation: { enabled: false },
		},
		categories: { demo: { models: [go, api, alternate] }, quick: { models: quick } },
		agents: { custom: { model: go, prompt: "Offline routing test" } },
	};
	const events = new Map<string, (event: object, ctx: object) => unknown>();
	mkdirSync(join(cwd, ".omo"));
	writeFileSync(join(cwd, ".omo/omo.json"), JSON.stringify({ categories: { quick: config.categories.quick } }));
	const tools = new Map<string, object>();
	await createTaskComponent({
		loadConfig: () => ({ config, diagnostics: [], layers: [] }), loadSkills: () => ({ prepend: "", resolved: [], missing: [] }),
		runnerFactories: { inProcess: record, process: record }, loadJobWidgetHost: () => ({}),
	}).register({
		cwd, registerFlag: noop, getFlag: noop, registerCommand: noop, sendMessage: noop, registerMessageRenderer: noop,
		registerTool: (tool: { name: string }) => tools.set(tool.name, tool), on: events.set.bind(events),
	}, { logger: { info: noop, warn: noop } });
	await events.get("context")?.({ messages: [] }, ctx);
	const tool = host.wrapRegisteredTool({ definition: tools.get("task"), sourceInfo: extension.sourceInfo }, runner);
	function execute(input: object, signal?: AbortSignal) {
		const call = { type: "toolCall", id: "call", name: "task", arguments: { prompt: "offline", load_skills: [], ...input } };
		return runToolCall(call, {
			tools: [tool], context: { messages: [], tools: [tool] }, assistantMessage: { role: "assistant", content: [call] }, signal,
			beforeToolCall: ({ args }: { args: object }) => runner.emitToolCall({ type: "tool_call", toolName: "task", toolCallId: call.id, input: args }, { signal }),
			afterToolCall: ({ args, result }: { args: object; result: object }) =>
				runner.emitToolResult({ type: "tool_result", toolName: "task", toolCallId: call.id, input: args, ...result }),
		});
	}
	const now = Date.now();
	store.mergeAccounts([{
		provider: "opencode-go", account: "one", label: "one", source: "subscription", tier: "exhausted",
		windows: [{ id: "weekly", label: "week", kind: "weekly", usedPercent: 100 }], subLimits: [], models: [], fetchedAt: now,
	}], now);
	mkdirSync(join(cwd, "sessions"));
	writeFileSync(join(cwd, "sessions", "usage.jsonl"), JSON.stringify({
		type: "message", message: { role: "assistant", provider: "openai", model: "gpt-6", timestamp: now, usage: { cost: { total: 1 } } },
	}) + "\n");
	store.saveConfig({ spendCap: { dailyUsd: capped ? 1 : 2 } });
	return { execute, launches, runner, registry, session };
}

async function expandedSwarm() {
	const loader = host.loadSkillsFromDir({ dir: join(import.meta.dir, "../skills/swarm"), source: "user" });
	const session = Object.create(host.AgentSession.prototype);
	Object.defineProperty(session, "resourceLoader", { value: { getSkills: () => loader } });
	session._emit = () => undefined;
	const prompt = await session._expandSkillCommand("$swarm Port independent parsers");
	expect(host.parseSkillBlock(prompt)?.name).toBe("swarm");
	return prompt;
}

test.each([true, false])("a real expanded swarm filters workers at launch without bypassing a spend cap (capped=%s)", async capped => {
	const f = await fixture([alternate, small], capped);
	await f.runner.emitBeforeAgentStart(await expandedSwarm(), undefined, "", {});
	const outcome = await f.execute({ category: "quick", run_in_background: true, task_summary: "Port a parser" });
	expect(f.launches.map(s => s.model), JSON.stringify(outcome.result.content)).toEqual(capped ? [] : [small]);
	if (capped) expect(outcome.isError).toBe(true);
	expect(f.registry.getAvailable().map((m: { name: string }) => m.name)).toEqual([alternate, small]);
});

test("a ready swarm does not hide the unrelated session's model before its tool result", async () => {
	const f = await fixture([alternate, small], false);
	const other = f.session("other").createContext();
	await f.runner.emitBeforeAgentStart(await expandedSwarm(), undefined, "", {});
	await f.runner.emitToolCall({ type: "tool_call", toolName: "task", toolCallId: "in-flight", input: { category: "quick" } });
	try {
		expect(other.model?.name).toBe(alternate);
		expect(other.modelRegistry.getAvailable().map((m: { name: string }) => m.name)).toEqual([alternate, small]);
	} finally {
		await f.runner.emit({ type: "session_abort" });
	}
});

test("a mixed quick chain is rejected before a swarm worker can start on a large model", async () => {
	const f = await fixture([alternate, small], false, [alternate, small]);
	await f.runner.emitBeforeAgentStart(await expandedSwarm(), undefined, "", {});
	const outcome = await f.execute({ category: "quick", run_in_background: true, task_summary: "Check the parser" });
	expect(outcome.isError).toBe(true);
	expect(f.launches).toEqual([]);
});
test.each([
	{ input: { category: "demo", model: " " }, expected: { model: alternate } },
	{ input: { subagent_type: "custom", model: "KIMI" }, expected: { model: alternate, variant: "medium" } },
])("native task execution skips exhausted and capped models: %j", async ({ input, expected }) => {
	const f = await fixture();
	const outcome = await f.execute(input);
	expect(f.launches).toMatchObject([expected]);
	expect(outcome.result.details).toMatchObject({ model: expected.model, resolved_model: { source: "category" in input ? "category" : "explicit" } });
	expect(f.registry.getAvailable().map((m: { name: string }) => m.name)).toEqual([go, api, alternate]);
});

test("explicit pin outside the available snapshot still obeys the cap", async () => {
	const f = await fixture([alternate]);
	const outcome = await f.execute({ subagent_type: "custom", model: api });
	expect(f.launches).toEqual([]);
	expect(outcome.isError).toBe(true);
	expect(outcome.result.content).toMatchObject([{ text: expect.stringContaining("Task quota:") }]);
});

test("a hidden exhausted pin may fall back only to an available model", async () => {
	const f = await fixture([alternate]);
	await f.execute({ subagent_type: "custom", model: "KIMI" });
	expect(f.launches).toEqual([{ model: alternate, variant: "medium" }]);
});

test("session abort releases only its own ready category when no result arrives", async () => {
	const f = await fixture();
	const original = f.registry.getAvailable;
	await f.runner.emitToolCall({ type: "tool_call", toolName: "task", toolCallId: "cancel", input: { category: "demo" } });
	expect(f.registry.getAvailable().map((m: { name: string }) => m.name)).toEqual([alternate]);
	await f.session("unrelated").emit({ type: "session_abort" });
	expect(f.registry.getAvailable().map((m: { name: string }) => m.name)).toEqual([alternate]);
	await f.runner.emit({ type: "session_abort" });
	expect(f.registry.getAvailable).toBe(original);
});

test("Senpi refuses a capped effective API request but admits subscriptions", async () => {
	const f = await fixture();
	const request = (provider: string) => f.runner.emitBeforeProviderRequest({}, undefined, { model: { provider, id: "gpt-6" } });
	expect(await request("cursor")).toEqual({});
	await expect(request("openai")).rejects.toBeInstanceOf(host.ProviderRequestRefusedError);
});
