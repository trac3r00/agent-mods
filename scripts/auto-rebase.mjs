#!/usr/bin/env node
// Rebase open same-repo PRs that are behind their base. Stacked PRs keep their own base, so a child
// is updated only after its parent branch has moved. Forks, drafts, and PRs labeled no-auto-rebase
// are skipped. A conflict is labeled and commented; the branch is left alone.
//
//   node scripts/auto-rebase.mjs           update every eligible PR
//   node scripts/auto-rebase.mjs --dry-run print the plan
import { execFileSync } from "node:child_process";
import { pathToFileURL } from "node:url";

export const SKIP_LABEL = "no-auto-rebase";
export const CONFLICT_LABEL = "rebase-conflict";

export function eligible(pr, repo) {
	if (pr.isDraft) return { ok: false, reason: "draft" };
	if (pr.isCrossRepository || (pr.headRepository?.nameWithOwner && pr.headRepository.nameWithOwner !== repo)) return { ok: false, reason: "fork" };
	if ((pr.labels ?? []).some((label) => (label.name ?? label) === SKIP_LABEL)) return { ok: false, reason: "labeled" };
	return { ok: true };
}

/** Parents before children: a PR whose base is another same-repo open PR's head comes later. */
export function rebaseOrder(prs, repo) {
	const byHead = new Map(prs.filter((pr) => !pr.isCrossRepository && !(pr.headRepository?.nameWithOwner && pr.headRepository.nameWithOwner !== repo)).map((pr) => [pr.headRefName, pr]));
	const seen = new Set();
	const ordered = [];
	const visit = (pr) => {
		if (seen.has(pr.number)) return;
		seen.add(pr.number);
		const parent = byHead.get(pr.baseRefName);
		if (parent) visit(parent);
		ordered.push(pr);
	};
	for (const pr of prs) visit(pr);
	return ordered;
}

export function isConflict(detail) {
	return /conflict|cannot be rebased|not mergeable/i.test(detail);
}

export function isCurrent(detail) {
	return /already up[- ]to[- ]date|is up to date|no new commits/i.test(detail);
}

function gh(args, options = {}) {
	return execFileSync("gh", args, { encoding: "utf8", ...options });
}

function listOpen(repo) {
	const prs = [];
	for (let page = 1; ; page++) {
		const batch = JSON.parse(gh(["api", `repos/${repo}/pulls?state=open&per_page=100&page=${page}`]));
		prs.push(...batch.map((pr) => ({
			number: pr.number,
			isDraft: pr.draft,
			isCrossRepository: pr.head.repo?.full_name !== repo,
			headRefName: pr.head.ref,
			baseRefName: pr.base.ref,
			headRepository: { nameWithOwner: pr.head.repo?.full_name },
			labels: pr.labels,
		})));
		if (batch.length < 100) return prs;
	}
}

function comment(repo, number, body) {
	gh(["pr", "comment", String(number), "--repo", repo, "--body", body]);
}

function addLabel(repo, number, label) {
	try {
		gh(["label", "create", label, "--repo", repo, "--color", "B60205", "--description", "Auto-rebase could not update this branch"]);
	} catch {
		// The label already exists.
	}
	gh(["pr", "edit", String(number), "--repo", repo, "--add-label", label]);
}

export function plan(prs, repo) {
	return rebaseOrder(prs, repo).map((pr) => ({ pr, ...eligible(pr, repo) }));
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) {
	const repo = process.env.GITHUB_REPOSITORY;
	if (!repo) throw new Error("GITHUB_REPOSITORY is required");
	const dry = process.argv.includes("--dry-run");
	const steps = plan(listOpen(repo), repo);
	let failed = 0;
	for (const step of steps) {
		const { pr } = step;
		if (!step.ok) {
			process.stdout.write(`skip #${pr.number} (${step.reason})\n`);
			continue;
		}
		process.stdout.write(`rebase #${pr.number} onto ${pr.baseRefName}\n`);
		if (dry) continue;
		try {
			gh(["pr", "update-branch", String(pr.number), "--repo", repo, "--rebase"]);
		} catch (error) {
			const detail = error instanceof Error ? `${error.message}\n${error.stderr ?? ""}` : String(error);
			if (isCurrent(detail)) {
				process.stdout.write(`current #${pr.number}\n`);
				continue;
			}
			failed++;
			if (!isConflict(detail)) {
				process.stderr.write(`error #${pr.number}: ${detail}\n`);
				continue;
			}
			try {
				addLabel(repo, pr.number, CONFLICT_LABEL);
				comment(repo, pr.number, `Auto-rebase could not rebase this branch onto \`${pr.baseRefName}\`. The branch was left unchanged. Resolve the conflict, or add the \`no-auto-rebase\` label to skip this PR.`);
			} catch (reportError) {
				process.stderr.write(`report #${pr.number}: ${reportError instanceof Error ? reportError.message : String(reportError)}\n`);
			}
			process.stderr.write(`conflict #${pr.number}\n`);
		}
	}
	process.exitCode = failed ? 1 : 0;
}
