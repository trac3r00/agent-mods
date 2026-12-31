import { expect, setSystemTime, test } from "bun:test";
import { selector } from "../src/modules/usage/subscription-fallback.ts";
import type { AccountUsage } from "../src/modules/usage/types.ts";
import { codex, fixture, go, NOW, other, preview } from "./usage-task-fixture.ts";

const api = "openai/gpt-6.3-astra";

function spent(model: string, extra: Partial<AccountUsage> = {}): AccountUsage {
	return {
		provider: model.slice(0, model.indexOf("/")), account: "one", label: "one", source: "subscription",
		windows: [{ id: "weekly", label: "week", kind: "weekly", usedPercent: 100, resetsAt: NOW + 60_000 }],
		tier: "exhausted", subLimits: [], models: [], fetchedAt: NOW, ...extra,
	};
}

test("OmO category planning promotes the first eligible model and cannot reselect a blocked pin", async () => {
	const f = fixture();
	const resolve = await preview(f);
	expect(resolve()).toMatchObject({ demo: go, pinned: go });
	f.store.mergeAccounts([spent(go), spent(codex)], NOW);
	await f.start({ category: "demo" });
	expect(resolve()).toMatchObject({ demo: other, pinned: null });
	expect(f.registry.getAll().map(selector)).toEqual([go, codex, other]);
	f.emit("tool_result", "first");
	expect(resolve()).toMatchObject({ demo: go, pinned: go });
});

test("explicit pins use the configured chain, preserve fallback effort and batch inheritance", async () => {
	const f = fixture();
	f.store.mergeAccounts([spent(go), spent(codex)], NOW);
	f.retry.chains[`${go}:high`] = ["missing/model", codex, `${other}:medium`];
	const input = { subagent_type: "custom", model: `${go}:high`, tasks: [{ prompt: "inherited" }, { prompt: "override", model: other }] };
	expect(await f.start(input)).toBeUndefined();
	expect(input.model).toBe(`${other}:medium`);
	expect(input.tasks[1]?.model).toBe(other);
	expect(f.available()).toEqual([go, codex, other]);
});

test.each([
	{ tier: "included" }, { tier: "unknown" }, { error: "no usage" }, { fetchedAt: NOW - 900_001 },
	{ fetchedAt: NOW + 1 }, { tier: "paid" },
] satisfies Partial<AccountUsage>[])("one unproven or usable account keeps its lane: %j", async (extra) => {
	const f = fixture();
	f.store.mergeAccounts([spent(go), spent(go, { account: "two", ...extra })], NOW);
	await f.start({ category: "demo" });
	expect(f.available()).toEqual([go, codex, other]);
});

test("a fresh spent window expires at reset without waiting for another poll", async () => {
	const f = fixture();
	f.store.mergeAccounts([spent(go, { refreshError: "retained" })], NOW);
	await f.start({ category: "demo" });
	expect(f.available()).toEqual([codex, other]);
	f.emit("tool_result", "first");
	setSystemTime(NOW + 60_000);
	await f.start({ category: "demo" });
	expect(f.available()).toEqual([go, codex, other]);
});

test("model-level blocks expire independently and broker accounts stay in their upstream family", async () => {
	const f = fixture(["cpa/claude-opus-5", "cpa/claude-sonnet-5", "cpa/gpt-6", "cpa/gpt-5", other]);
	f.store.mergeAccounts([
		spent(other, { tier: "included", windows: [], account: "claude-a", subLimits: [{ id: "opus", kind: "weekly", label: "Opus", scope: "opus", usedPercent: 100 }] }),
		spent(other, { tier: "included", windows: [], account: "codex-a", models: [{ model: "gpt-6", available: false, availableAt: NOW + 1 }] }),
	], NOW);
	await f.start({ category: "demo" });
	expect(f.available()).toEqual(["cpa/claude-sonnet-5", "cpa/gpt-5", other]);
	f.emit("tool_result", "first");
	setSystemTime(NOW + 1);
	await f.start({ category: "demo" });
	expect(f.available()).toEqual(["cpa/claude-sonnet-5", "cpa/gpt-6", "cpa/gpt-5", other]);
});

test("overlapping task views keep both exclusions until each call finishes or aborts", async () => {
	const f = fixture();
	const { find, getAvailable } = f.registry;
	const controller = new AbortController();
	f.store.mergeAccounts([spent(go)], NOW);
	await f.start({ category: "demo" }, "a", controller.signal);
	f.store.mergeAccounts([spent(codex)], NOW, new Set(["opencode-go"]));
	await f.start({ category: "demo" }, "b");
	expect(f.available()).toEqual([other]);
	expect(f.registry.find("opencode-go", "kimi")).toBeUndefined();
	controller.abort();
	expect(f.available()).toEqual([go, other]);
	f.emit("tool_execution_end", "b");
	expect(f.registry.getAvailable).toBe(getAvailable);
	expect(f.registry.find).toBe(find);
});

test.each(["agent_end", "session_shutdown"])("%s closes an abandoned dispatch without a tool_result", async (end) => {
	const f = fixture();
	const input = { category: "demo" };
	f.store.mergeAccounts([spent(go)], NOW);
	await f.emit("tool_call", "abandoned", input);
	expect(f.available()).toEqual([go, codex, other]);
	f.emit("tool_call_ready", "abandoned", input);
	expect(f.available()).toEqual([codex, other]);
	f.emit(end, "abandoned");
	expect(f.available()).toEqual([go, codex, other]);
	expect(f.registry.find("opencode-go", "kimi")?.id).toBe("kimi");
});

test("all exhausted refuses before dispatch without exposing a cold registry", async () => {
	const f = fixture([go, codex]);
	f.store.mergeAccounts([spent(go), spent(codex)], NOW);
	expect(await f.start({ category: "demo" })).toMatchObject({ block: true });
	expect(f.available()).toEqual([go, codex]);
});

test("foreground planning releases at child admission, not during the first batch item", async () => {
	const f = fixture();
	f.store.mergeAccounts([spent(go)], NOW);
	const single = { category: "demo" };
	const batch = { tasks: [single, single] };
	const admitted = { details: { task_id: "st_child" } };
	await f.start(single, "foreground");
	f.emit("tool_execution_update", "foreground", single, undefined, admitted);
	expect(f.available()).toEqual([go, codex, other]);
	await f.start(batch, "batch");
	f.emit("tool_execution_update", "batch", batch, undefined, admitted);
	expect(f.available()).toEqual([codex, other]);
	f.emit("tool_result", "batch");
	expect(f.available()).toEqual([go, codex, other]);
});

test.each([
	{ disabled: false, chain: undefined },
	{ disabled: false, chain: [] },
	{ disabled: true, chain: [api] },
	{ disabled: false, chain: [go, "missing/model"] },
])("exhaustion never invents a paid escape from a pin: %j", async ({ disabled, chain }) => {
	const f = fixture([codex, api, go]);
	f.store.mergeAccounts([spent(codex), spent(go)], NOW);
	f.retry.modelFallback = !disabled;
	if (chain) f.retry.chains[codex] = chain;
	const input = { subagent_type: "custom", model: codex };
	expect(await f.start(input)).toMatchObject({ block: true });
	expect(input.model).toBe(codex);
});

test.each([
	{ tier: "unknown", expected: codex },
	{ tier: "exhausted", fetchedAt: NOW - 900_001, expected: codex },
	{ tier: "paid", expected: codex },
	{ tier: "paid", never: true, expected: api },
	{ tier: "exhausted", expected: api },
] as const)("explicit API fallback respects all subscription readings and credit policy: %j", async (row) => {
	const f = fixture([go, codex, api]);
	if ("never" in row) f.store.saveConfig({ paidPolicy: "never" });
	f.store.mergeAccounts([spent(go), spent(codex), spent(codex, {
		account: "two", tier: row.tier, fetchedAt: "fetchedAt" in row ? row.fetchedAt : NOW,
	})], NOW);
	f.retry.chains[go] = [api];
	const input = { subagent_type: "custom", model: go };
	expect(await f.start(input)).toBeUndefined();
	expect(input.model).toBe(row.expected);
});

test("a capped API is skipped and a refused batch leaves earlier pins unchanged", async () => {
	const f = fixture([go, api, codex, "cursor/agent"]);
	f.store.saveConfig({ spendCap: { dailyUsd: 0 } });
	f.store.mergeAccounts([spent(go), spent(codex)], NOW);
	f.retry.chains[go] = [api, "cursor/agent"];
	const input = { subagent_type: "custom", tasks: [{ prompt: "one", model: go }, { prompt: "two", model: codex }] };
	expect(await f.start(input)).toMatchObject({ block: true });
	expect(input.tasks.map((t) => t.model)).toEqual([go, codex]);
	f.retry.chains[codex] = ["cursor/agent"];
	expect(await f.start(input)).toBeUndefined();
	expect(input.tasks.map((t) => t.model)).toEqual(["cursor/agent", "cursor/agent"]);
});

test("an explicit API pin prefers its configured subscription even before the first reading", async () => {
	const f = fixture([codex, api]);
	const input = { subagent_type: "custom", model: `${api}:high` };
	expect(await f.start(input)).toBeUndefined();
	expect(input.model).toBe(`${codex}:high`);
});

test("an exhausted API rung cannot be selected even after subscription exhaustion", async () => {
	const f = fixture([codex, api, other]);
	f.store.mergeAccounts([spent(codex), spent(api, { source: "api", windows: [] })], NOW);
	f.retry.chains[codex] = [api, other];
	const input = { subagent_type: "custom", model: codex };
	expect(await f.start(input)).toBeUndefined();
	expect(input.model).toBe(other);
});

test("a bare fallback id finds whichever provider serves it, a subscription before a paid API", async () => {
	const opus = "anthropic-subscription/claude-opus-5-6";
	const paid = "openai/kimi-k3.1-pro";
	const subscribed = "opencode-go/kimi-k3.1-pro";
	for (const [ids, expected] of [[[opus, paid], paid], [[opus, paid, other], paid]] as const) {
		const f = fixture([...ids]);
		f.store.mergeAccounts([spent(opus)], NOW);
		f.retry.chains["claude-opus-5-6"] = ["claude-fable-5-2:medium", "kimi-k3.1-pro:max"];
		const input = { subagent_type: "custom", model: opus };
		expect(await f.start(input)).toBeUndefined();
		expect(input.model).toBe(`${expected}:max`);
	}
	const codexTwin = "chatgpt-subscription/gpt-6.2-sol";
	const f = fixture([opus, "openai/gpt-6.2-sol", codexTwin, subscribed]);
	f.store.mergeAccounts([spent(opus)], NOW);
	f.retry.chains["claude-opus-5-6"] = ["gpt-6.2-sol"];
	const input = { subagent_type: "custom", model: opus };
	await f.start(input);
	expect(input.model).toBe(codexTwin);
});

test("a Claude limit named by its display name blocks only that model", async () => {
	const f = fixture(["cpa/claude-opus-5-6", "cpa/claude-opus-5-5", other]);
	f.store.mergeAccounts([
		spent(other, { tier: "included", windows: [], account: "claude-a", subLimits: [{ id: "opus", kind: "weekly", label: "Opus", scope: "Claude Opus 5.6", usedPercent: 100 }] }),
	], NOW);
	await f.start({ category: "demo" });
	expect(f.available()).toEqual(["cpa/claude-opus-5-5", other]);
});
