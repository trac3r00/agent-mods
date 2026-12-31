import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { modelWindowLookup } from "../src/modules/usage/model-catalog.ts";
import { UsageStore } from "../src/modules/usage/store.ts";

test("one activity refresh uses one coherent model catalog and the next sees replacements", t => {
	const root = mkdtempSync(join(tmpdir(), "activity-catalog-"));
	t.after(() => rmSync(root, { recursive: true, force: true }));
	const store = new UsageStore(root);
	const lookup = modelWindowLookup(store);
	assert.equal(lookup(undefined), undefined);
	store.saveModels({
		legacy: { provider: "one", id: "family/m", contextWindow: 100 },
		alternate: { provider: "two", id: "family/m", contextWindow: 200 },
		duplicate: { provider: "one", id: "family/m", contextWindow: 999 },
	});
	assert.equal(lookup("one/family/m"), 100);
	store.saveModels({
		"two/family/m": { provider: "two", id: "family/m", contextWindow: 400 },
		"other/family/m": { provider: "other", id: "family/m", contextWindow: 800 },
	});
	assert.equal(lookup("two/family/m"), 200);
	assert.equal(lookup("other/family/m"), undefined);
	const refreshed = modelWindowLookup(store);
	assert.equal(refreshed("two/family/m"), 400);
	assert.equal(refreshed("other/family/m"), 800);
	assert.equal(refreshed("one/family/m"), undefined);
});

test("an empty catalog is a valid snapshot until the next collection", t => {
	const root = mkdtempSync(join(tmpdir(), "empty-catalog-"));
	t.after(() => rmSync(root, { recursive: true, force: true }));
	const store = new UsageStore(root);
	const lookup = modelWindowLookup(store);
	assert.equal(lookup("p/m"), undefined);
	store.saveModels({ "p/m": { provider: "p", id: "m", contextWindow: 250 } });
	assert.equal(lookup("p/m"), undefined);
	assert.equal(modelWindowLookup(store)("p/m"), 250);
});
