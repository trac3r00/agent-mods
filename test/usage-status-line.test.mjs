import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { Analytics } from "../src/modules/usage/analytics.ts";
import { ExternalUsage } from "../src/modules/usage/external.ts";
import { Ledger } from "../src/modules/usage/ledger.ts";
import { UsageRuntime } from "../src/modules/usage/runtime.ts";
import { UsageStore } from "../src/modules/usage/store.ts";
import { statusLine } from "../src/modules/usage/view.ts";

function setup(t) {
	const root = mkdtempSync(join(tmpdir(), "usage-status-"));
	t.after(() => rmSync(root, { recursive: true, force: true }));
	const now = Date.UTC(2026, 11, 31, 12);
	t.mock.method(Date, "now", () => now);
	const store = new UsageStore(root);
	const rt = new UsageRuntime();
	const provider = "anthropic-subscription";
	const accounts = ["a", "b"].map((account, index) => ({
		provider, account, label: account, source: "subscription", fetchedAt: now, tier: "included",
		subLimits: [], models: [], windows: [{ id: "week", kind: "weekly", label: "Weekly", usedPercent: index ? 25 : 80 }],
	}));
	store.mergeAccounts(accounts, now);
	store.appendHistory(accounts.map(a => ({ ...a, fetchedAt: now - 3_600_000, windows: [{ ...a.windows[0], usedPercent: 20 }] })));
	store.appendHistory(accounts);
	let selected;
	const pool = {
		slots: async id => id === provider ? [{ name: "a", label: "Work" }, { name: "b", pinned: true }, { name: "missing" }] : [],
		lastUsed: async id => id === provider ? selected : undefined,
	};
	rt.parts = {
		store, ledger: new Ledger(root, store.path("ledger.json")), analytics: new Analytics(root, store.path("analytics.json")),
		external: new ExternalUsage(store.path("external.json")), engine: { pool },
	};
	let shown;
	const ctx = { agentDir: root, hasUI: true, sessionManager: { getSessionId: () => "s" }, ui: { setStatus: (_, line) => { shown = line; } } };
	rt.lastCtx = ctx;
	return {
		rt, store,
		select: async name => { selected = name; await rt.refreshIdentity(ctx); },
		draw: () => { rt.updateStatus(ctx); return shown; },
	};
}

test("usage status matches the dashboard across account switches, missing slots, pins and forecasts", async t => {
	const { rt, select, draw, store } = setup(t);
	for (const id of ["a", "b", "missing", undefined]) {
		await select(id);
		const expected = statusLine(rt.dashboard());
		if (id === "a") assert.match(expected, /Work 20% 2\/3 → out ~.+ · pin b/);
		if (id === "missing") assert.match(expected, /last missing \? 2\/3/);
		assert.equal(draw(), expected);
	}
	store.saveConfig({ statusLine: false });
	assert.equal(draw(), undefined);
});

test("compact updates do not touch the model catalog, analytics or history without a selected account", async t => {
	const { rt, select, draw, store } = setup(t);
	await select(undefined);
	const models = t.mock.method(store, "models");
	const analytics = t.mock.method(rt.parts.analytics, "data");
	const history = t.mock.method(store, "history");
	assert.equal(draw(), "⛁ claude last ? · pin b");
	assert.equal(history.mock.callCount(), 0);
	await select("a");
	assert.match(draw(), /Work 20% 2\/3 → out/);
	assert.equal(history.mock.callCount(), 1);
	assert.equal(models.mock.callCount(), 0);
	assert.equal(analytics.mock.callCount(), 0);
});
