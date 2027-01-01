import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { extensionPackageRoot } from "../../shared/paths.ts";
import { ACCOUNT_ROUTING_RECIPES, RECIPES } from "./catalog.ts";

const recipeVersions = (recipes: readonly { omoVersion?: string }[]): string[] =>
	recipes.flatMap((recipe) => (recipe.omoVersion ? [recipe.omoVersion] : []));

/** OmO versions whose engine passed compat and is listed in agentMods.testedWith. */
export function testedOmoVersions(root: string = extensionPackageRoot()): string[] {
	const manifest = JSON.parse(readFileSync(join(root, "package.json"), "utf8")) as { agentMods?: { testedWith?: string[] } };
	const tested = new Set(manifest.agentMods?.testedWith ?? []);
	const reportsDir = join(root, "compat", "reports");
	if (!existsSync(reportsDir)) return [];
	return readdirSync(reportsDir)
		.filter((name) => name.endsWith(".json"))
		.map((name) => JSON.parse(readFileSync(join(reportsDir, name), "utf8")) as { senpi?: string; omo?: string; pass?: boolean })
		.flatMap((report) => (report.pass === true && typeof report.senpi === "string" && tested.has(report.senpi) && typeof report.omo === "string" ? [report.omo] : []));
}

/** Tested OmO versions that need no repair recipe, because the engine ranks accounts itself. */
export function nativeReviewedVersions(root: string = extensionPackageRoot()): string[] {
	const repaired = new Set(recipeVersions(RECIPES));
	return testedOmoVersions(root).filter((version) => !repaired.has(version));
}

/** Versions `upgrade reviewed` may select: full-routing recipes, plus tested native builds. */
export function upgradeReviewedVersions(root: string = extensionPackageRoot()): string[] {
	return [...new Set([...recipeVersions(ACCOUNT_ROUTING_RECIPES), ...nativeReviewedVersions(root)])]
		.sort((a, b) => a.localeCompare(b, "en", { numeric: true }));
}
