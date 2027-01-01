import { expect, test } from "bun:test";
import { eligible, isConflict, isCurrent, rebaseOrder } from "../scripts/auto-rebase.mjs";

const repo = "trac3r00/agent-mods";

test("auto-rebase skips drafts, forks, and the opt-out label", () => {
	expect(eligible({ isDraft: true, isCrossRepository: false, labels: [] }, repo)).toEqual({ ok: false, reason: "draft" });
	expect(eligible({ isDraft: false, isCrossRepository: true, labels: [] }, repo)).toEqual({ ok: false, reason: "fork" });
	expect(eligible({ isDraft: false, isCrossRepository: false, labels: [{ name: "no-auto-rebase" }] }, repo)).toEqual({ ok: false, reason: "labeled" });
	expect(eligible({ isDraft: false, isCrossRepository: false, labels: [] }, repo)).toEqual({ ok: true });
});

test("stacked pull requests rebase parent before child", () => {
	const parent = { number: 1, headRefName: "stack-parent", baseRefName: "main" };
	const child = { number: 2, headRefName: "stack-child", baseRefName: "stack-parent" };
	expect(rebaseOrder([child, parent], repo).map((pr) => pr.number)).toEqual([1, 2]);
	const fork = { number: 3, headRefName: "stack-parent", baseRefName: "main", isCrossRepository: true };
	expect(rebaseOrder([child, fork, parent], repo).map((pr) => pr.number)).toEqual([1, 2, 3]);
});

test("auto-rebase tells a conflict apart from an already current branch", () => {
	expect(isConflict("merge conflict while rebasing")).toBe(true);
	expect(isCurrent("Pull request is already up to date")).toBe(true);
	expect(isConflict("HTTP 403")).toBe(false);
});
