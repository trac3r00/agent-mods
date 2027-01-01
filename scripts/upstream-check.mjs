#!/usr/bin/env node
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { RECIPES } from "../src/modules/repair/catalog.ts";
import { compareVersions, newestVersion, omoDistTags } from "./omo-versions.mjs";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");

/** OmO versions this checkout has already qualified: a reviewed recipe of either scope, or a passing compat report. */
export function reviewedVersions(recipes, tested = []) {
	return [...new Set([...recipes.flatMap((recipe) => (recipe.omoVersion ? [recipe.omoVersion] : [])), ...tested])].sort(compareVersions);
}

/** OmO versions whose engine is in agentMods.testedWith and recorded under compat/reports. */
export function testedOmoVersions(dir = root) {
	const manifest = JSON.parse(readFileSync(join(dir, "package.json"), "utf8"));
	const tested = new Set(manifest.agentMods?.testedWith ?? []);
	const reportsDir = join(dir, "compat", "reports");
	if (!existsSync(reportsDir)) return [];
	return readdirSync(reportsDir)
		.filter((name) => name.endsWith(".json"))
		.map((name) => JSON.parse(readFileSync(join(reportsDir, name), "utf8")))
		.flatMap((report) => (report.pass === true && tested.has(report.senpi) && typeof report.omo === "string" ? [report.omo] : []));
}

/** Upstream releases newer than the newest reviewed one; prereleases only when upstream's newest tag is one. */
export function upstreamStatus({ distTags, versions, engines = {}, time = {} }, reviewed) {
	const newest = newestVersion(distTags);
	const newestReviewed = reviewed.filter((version) => newest === undefined || compareVersions(version, newest) <= 0).at(-1);
	const stableOnly = newest !== undefined && !newest.includes("-");
	const unreviewed = versions
		.filter((version) => (!stableOnly || !version.includes("-")) && !reviewed.includes(version))
		.filter((version) => newestReviewed === undefined || compareVersions(version, newestReviewed) > 0)
		.filter((version) => newest === undefined || compareVersions(version, newest) <= 0)
		.sort(compareVersions)
		.map((version) => ({ version, engine: engines[version], published: time[version] }));
	return { newest, newestReviewed, reviewed, upToDate: newest !== undefined && reviewed.includes(newest), unreviewed };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
	const args = process.argv.slice(2);
	const reviewed = reviewedVersions(RECIPES, testedOmoVersions());
	if (args.includes("--newest-reviewed")) {
		process.stdout.write(`${reviewed.at(-1) ?? ""}\n`);
	} else {
		const status = upstreamStatus(await omoDistTags(), reviewed);
		if (args.includes("--json")) process.stdout.write(`${JSON.stringify(status, null, 2)}\n`);
		else {
			process.stdout.write(`newest OmO: ${status.newest} · newest reviewed: ${status.newestReviewed}\n`);
			if (status.upToDate) process.stdout.write("up to date: the newest OmO has been reviewed\n");
			for (const entry of status.unreviewed) process.stdout.write(`needs review: omo-ai ${entry.version} (engine ${entry.engine ?? "?"}, published ${entry.published ?? "?"})\n`);
		}
		if (args.includes("--check") && !status.upToDate) process.exitCode = 3;
	}
}
