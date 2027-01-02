import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { extensionPackageRoot } from "../../shared/paths.js";
import { compareEngineVersions } from "../../shared/versions.js";
import { ACCOUNT_ROUTING_RECIPES, RECIPES } from "./catalog.js";
const NATIVE_ENGINE = "2026.11.30";
const recipeVersions = (recipes) => recipes.flatMap((recipe) => (recipe.omoVersion ? [recipe.omoVersion] : []));
function testedReports(root) {
    const manifest = JSON.parse(readFileSync(join(root, "package.json"), "utf8"));
    const tested = new Set(manifest.agentMods?.testedWith ?? []);
    const reportsDir = join(root, "compat", "reports");
    if (!existsSync(reportsDir))
        return [];
    return readdirSync(reportsDir)
        .filter((name) => name.endsWith(".json"))
        .map((name) => JSON.parse(readFileSync(join(reportsDir, name), "utf8")))
        .flatMap((report) => (report.pass === true && typeof report.senpi === "string" && tested.has(report.senpi) && typeof report.omo === "string" ? [{ senpi: report.senpi, omo: report.omo }] : []));
}
/** OmO versions whose engine passed compat and is listed in agentMods.testedWith. */
export function testedOmoVersions(root = extensionPackageRoot()) {
    return testedReports(root).map((report) => report.omo);
}
/** Tested OmO versions that need no repair recipe, because the engine ranks accounts itself. */
export function nativeReviewedVersions(root = extensionPackageRoot()) {
    const repaired = new Set(recipeVersions(RECIPES));
    return testedReports(root)
        .filter((report) => !repaired.has(report.omo) && compareEngineVersions(report.senpi, NATIVE_ENGINE) >= 0)
        .map((report) => report.omo);
}
/** Versions `upgrade reviewed` may select: full-routing recipes, plus tested native builds. */
export function upgradeReviewedVersions(root = extensionPackageRoot()) {
    return [...new Set([...recipeVersions(ACCOUNT_ROUTING_RECIPES), ...nativeReviewedVersions(root)])]
        .sort((a, b) => a.localeCompare(b, "en", { numeric: true }));
}
