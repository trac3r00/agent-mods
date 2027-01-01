import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { isAbsolute, join, resolve } from "node:path";
import { parseArgs } from "node:util";
import { isCode, isTest } from "../skills/max-build/scripts/harness-core.mjs";
import { report } from "../skills/max-build/scripts/harness-report.mjs";
import { repository } from "../skills/max-build/scripts/harness-repo.mjs";
import { UsageError } from "../skills/max-build/scripts/git-diff.mjs";

const skills = resolve(import.meta.dirname, "../skills");
const harness = join(skills, "max-build/scripts/harness.mjs");
const usage = `agent-mods verify [--project DIR] [--base REF] [--runner ABSOLUTE_PATH] [--json]
Runs affected tests in a trusted Git checkout. A runner receives one JSON job per skill on stdin.
Exit 0 passed, 1 failed or incomplete, 2 invalid invocation or setup.`;

function inspect(repo, command) {
	const args = [harness, command, "--base", repo.base, "--json"];
	if (command === "test") args.push("--rerun");
	const result = spawnSync(process.execPath, args, {
		cwd: repo.root, encoding: "utf8", timeout: 180_000, killSignal: "SIGKILL", maxBuffer: 16 * 1024 * 1024,
	});
	if (result.error || ![0, 1].includes(result.status) || !result.stdout) {
		throw new UsageError(result.error?.message || result.stderr.trim() || `${command} stopped: ${result.signal}`);
	}
	return JSON.parse(result.stdout);
}

function jobsFor(check, tests) {
	const paths = Object.keys(check.state);
	const jobs = [];
	const findings = [...check.slop, ...check.direction, ...check.broken, ...check.missing, ...check.stale, ...check.repeated];
	if (findings.length) jobs.push({
		skill: "max-build", paths: [...new Set(findings.map(f => f.path))],
		task: "Review the flagged changes against project direction, callers and duplicate implementations.", findings,
	});
	const gaps = new Set([...check.tests.unreached, ...check.analysed]);
	for (const test of tests) if (test.status !== "passed" || test.unsteady) gaps.add(test.path);
	const selected = new Set(check.tests.run);
	for (const path of paths) {
		if ((!tests.length && isCode(path)) || (isTest(path) && !selected.has(path))) gaps.add(path);
	}
	if (gaps.size) jobs.push({
		skill: "max-test", paths: [...gaps],
		task: "Reproduce missing or unstable coverage. Exercise a failure case and a neighboring behavior.",
	});
	const surfaces = paths.filter(path => !isTest(path));
	if (surfaces.length) jobs.push({
		skill: "max-qa", paths: surfaces,
		task: "Exercise the changed user path from a cold start and report an observed result and a counterexample.",
	});
	return jobs;
}

function runSkill(job, project, runner) {
	const instructions = join(skills, job.skill, "SKILL.md");
	const request = { ...job, project, instructions, readOnly: true };
	if (!runner) return { ...request, status: "missing" };
	const error = evidence => ({ ...request, status: "error", evidence });
	if (!existsSync(instructions)) return error("Skill not installed");
	const script = runner.endsWith(".mjs");
	const child = spawnSync(script ? process.execPath : runner, script ? [runner] : [], {
		cwd: project, input: JSON.stringify(request), encoding: "utf8", timeout: 120_000, killSignal: "SIGKILL",
	});
	if (child.error || child.status !== 0) return error(child.error?.message || `Runner exited ${child.status ?? child.signal}`);
	try {
		const reply = JSON.parse(child.stdout);
		if (reply?.skill !== job.skill || !["passed", "failed", "incomplete"].includes(reply.status)
			|| typeof reply.evidence !== "string" || !reply.evidence.trim()) return error("Invalid skill response");
		return { ...request, status: reply.status, evidence: reply.evidence };
	} catch (cause) {
		if (!(cause instanceof SyntaxError)) throw cause;
		return error("Runner did not return JSON");
	}
}

function review(values) {
	if (values.runner !== undefined && !isAbsolute(values.runner)) throw new UsageError("--runner requires an absolute path");
	const repo = repository(values, resolve(values.project ?? "."));
	const check = inspect(repo, "check");
	const tests = check.tests.run.length ? inspect(repo, "test").results : [];
	const reviews = jobsFor(check, tests).map(job => runSkill(job, repo.root, values.runner));
	const stale = JSON.stringify(check.state) !== JSON.stringify(inspect(repo, "check").state);
	const failed = check.blockers > 0 || tests.some(t => t.status === "failed" || t.unsteady)
		|| reviews.some(s => s.status === "failed" || s.status === "error");
	const incomplete = stale || !check.changed || check.tests.unreached.length > 0 || tests.length !== check.tests.run.length
		|| tests.some((test, index) => test.path !== check.tests.run[index])
		|| tests.some(t => t.status !== "passed") || reviews.some(s => s.status !== "passed");
	return {
		status: failed ? "failed" : incomplete ? "incomplete" : "passed", stale, changed: check.changed,
		blockers: check.blockers, errors: report(check).err, slop: check.slop, direction: check.direction, broken: check.broken, missing: check.missing,
		unlinted: check.unlinted, tests, unreached: check.tests.unreached, skills: reviews,
	};
}

export function verifyChange(args) {
	try {
		const { values } = parseArgs({ args, options: {
			project: { type: "string" }, base: { type: "string" }, runner: { type: "string" },
			json: { type: "boolean" }, help: { type: "boolean", short: "h" },
		} });
		if (values.help) {
			console.log(usage);
			return 0;
		}
		const result = review(values);
		if (values.json) console.log(JSON.stringify(result));
		else {
			console.log(`${result.status}: ${result.changed} changed, ${result.blockers} blockers, ${result.tests.length} tests`);
			for (const error of result.errors) console.error(error);
			for (const path of result.unreached) console.log(`No test reaches ${path}`);
			for (const item of [...result.tests, ...result.skills]) console.log(`${item.status} ${item.path ?? item.skill}: ${item.evidence ?? item.output ?? item.task ?? ""}`);
			if (!result.changed) console.log("No changes to verify. Compare with --base REF.");
			if (result.skills.some(s => s.status === "missing")) console.log("Supply --runner ABSOLUTE_PATH to run the missing skills.");
			if (result.stale) console.log("Change moved during verification. Run again.");
		}
		return result.status === "passed" ? 0 : 1;
	} catch (cause) {
		if (!(cause instanceof UsageError || cause instanceof SyntaxError || String(cause?.code).startsWith("ERR_PARSE_ARGS"))) throw cause;
		if (args.includes("--json")) console.log(JSON.stringify({ status: "error", error: cause.message }));
		else console.error(cause.message);
		return 2;
	}
}
