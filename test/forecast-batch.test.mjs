import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { findOpportunity } from "../src/modules/backlog/core.ts";
import { UsageStore } from "../src/modules/usage/store.ts";
import { buildDashboard } from "../src/modules/usage/view.ts";

const now = Date.UTC(2026, 11, 28, 12);
const hour = 3_600_000;
function account(provider, name) {
	return {
		provider, account: name, label: `${provider} ${name}`, source: "subscription", fetchedAt: now,
		windows: [{ id: "week", label: "Weekly", kind: "weekly", usedPercent: 30, resetsAt: now + hour }],
		models: [], subLimits: [], tier: "included",
	};
}

test("dashboard and backlog isolate names across providers, missing readings, resets and errors", t => {
	const home = mkdtempSync(join(tmpdir(), "forecast-batch-"));
	t.after(() => rmSync(home, { recursive: true, force: true }));
	const store = new UsageStore(home);
	const accounts = [account("alpha", "same"), account("beta", "same"), account("alpha", "missing"),
		{ ...account("alpha", "lost"), error: "disconnected" }];
	store.mergeAccounts(accounts, now);
	store.appendHistory(accounts.slice(0, 2).map(a => ({ ...a, fetchedAt: now - 2 * hour, windows: [{ ...a.windows[0], usedPercent: 90 }] })));
	store.appendHistory(accounts.slice(0, 2).map((a, i) => ({ ...a, fetchedAt: now - hour, windows: [{ ...a.windows[0], usedPercent: i ? 25 : 10 }] })));
	store.appendHistory(accounts);
	const state = buildDashboard({ store, now, ledgerDays: {}, steeringAvailable: false });
	assert.deepEqual(state.providers.flatMap(p => p.accounts.map(a => [a.label, a.forecast?.unusedAtReset])), [
		["alpha same", 50], ["alpha missing", undefined], ["alpha lost", undefined], ["beta same", 65],
	]);
	const history = store.history(now - 6 * hour);
	assert.equal(findOpportunity(accounts, history, now, 60)?.label, "beta same");
	assert.equal(findOpportunity(accounts, history, now, 66), undefined);
});

test("a backlog decision reads history in linear work across many accounts", () => {
	let reads = 0;
	const accounts = Array.from({ length: 80 }, (_, i) => account("pool", `slot-${i}`));
	const history = accounts.flatMap(a => [0, 1].map(i => ({
		get p() { reads++; return a.provider; }, a: a.account, t: now - i * hour, w: [["week", "weekly", 30 - i]],
	})));
	assert.equal(findOpportunity(accounts, history, now, 60)?.label, "pool slot-0");
	assert.ok(reads <= history.length * 4, `${reads} provider reads for ${history.length} history rows`);
});
