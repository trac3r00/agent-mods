import { onTestFinished, setSystemTime } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { UsageRuntime } from "../src/modules/usage/runtime.ts";
import { UsageStore } from "../src/modules/usage/store.ts";
import { registerTaskRouting } from "../src/modules/usage/task-routing.ts";
import { selector } from "../src/modules/usage/subscription-fallback.ts";

export const NOW = 1_800_000_000_000;
export const go = "opencode-go/kimi";
export const codex = "chatgpt-subscription/gpt-6.3-astra";
export const other = "cpa/gemini-4-neon";

export function fixture(ids: string[] = [go, codex, other]) {
	const cwd = mkdtempSync(join(tmpdir(), "task-routing-"));
	onTestFinished(() => {
		setSystemTime();
		rmSync(cwd, { recursive: true, force: true });
	});
	setSystemTime(NOW);
	const store = new UsageStore(cwd);
	const models = ids.map((key) => ({ provider: key.slice(0, key.indexOf("/")), id: key.slice(key.indexOf("/") + 1) }));
	const registry = {
		getAvailable: () => models,
		getAll: () => models,
		find: (p: string, id: string) => models.find((m) => m.provider === p && m.id === id),
	};
	const handlers = new Map<string, (...args: never[]) => unknown>();
	const retry: { modelFallback: boolean; chains: Record<string, readonly string[]> } = { modelFallback: true, chains: {} };
	registerTaskRouting({
		on: (name: string, fn: (...args: never[]) => unknown) => {
			handlers.set(name, fn);
			return () => handlers.delete(name);
		},
	}, new UsageRuntime());
	const sessionManager = { getSessionId: () => "fixture" };
	function emit(type: string, toolCallId: string, input: object = {}, signal?: AbortSignal, partialResult?: object) {
		const handler = handlers.get(type);
		if (!handler) throw new Error(`No ${type} handler`);
		return Reflect.apply(handler, undefined, [
			{ type, toolName: "task", toolCallId, input, args: input, partialResult },
			{ agentDir: cwd, cwd, modelRegistry: registry, signal, sessionManager, sessionSettings: { getRetryFallbackSettings: () => retry } },
		]);
	}
	return {
		cwd, registry, emit, store, retry, available: () => registry.getAvailable().map(selector),
		quick(models: readonly string[]) {
			mkdirSync(join(cwd, ".omo"), { recursive: true });
			writeFileSync(join(cwd, ".omo/omo.json"), JSON.stringify({ categories: { quick: { models } } }));
		},
		async prompt(prompt: string, preview = false) {
			const before = handlers.get("before_agent_start");
			if (!before) throw new Error("No before_agent_start handler");
			await Reflect.apply(before, undefined, [{ prompt, preview, trigger: "prompt" }, { sessionManager }]);
		},
		async start(input: object, id = "first", signal?: AbortSignal) {
			const result = await emit("tool_call", id, input, signal);
			if (!result) await emit("tool_call_ready", id, input);
			return result;
		},
	};
}

export async function preview(f: ReturnType<typeof fixture>, quick: readonly string[] = []) {
	if (quick.length) f.quick(quick);
	const engine = realpathSync(join(import.meta.dir, "../.host/senpi"));
	const root = join(engine, "../../..");
	const plugin = [root, join(root, "node_modules/omo-ai")].map((base) => join(base, "plugin/extensions/omo-task.js")).find(existsSync);
	if (!plugin) throw new Error("No OmO task plugin alongside the linked engine");
	const { createTaskComponent } = await import(plugin);
	const noop = () => undefined;
	const config = { categories: { demo: { models: [go, codex, other] }, pinned: { model: go }, quick: { models: quick } } };
	const events = new Map<string, (event: object, ctx: object) => unknown>();
	const rpc = new Map<string, () => { rows: { name: string; effective: string | null }[] }>();
	await createTaskComponent({
		loadConfig: () => ({ config, diagnostics: [], layers: [] }), loadSkills: () => [],
		runnerFactories: { inProcess: () => ({}), process: () => ({}) }, loadJobWidgetHost: () => ({}),
	}).register({
		cwd: f.cwd, registerFlag: noop, getFlag: noop, registerTool: noop, registerCommand: noop,
		sendMessage: noop, registerMessageRenderer: noop, rpc: { handle: rpc.set.bind(rpc) }, on: events.set.bind(events),
	}, { logger: { info: noop, warn: noop } });
	await events.get("context")?.({ messages: [] }, { cwd: f.cwd, modelRegistry: f.registry });
	const resolve = rpc.get("omo.modelRouting.resolve");
	if (!resolve) throw new Error("No native model-routing RPC");
	return () => Object.fromEntries(resolve().rows.map((r) => [r.name, r.effective]));
}
