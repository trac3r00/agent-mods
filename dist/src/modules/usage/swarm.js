var __rewriteRelativeImportExtension = (this && this.__rewriteRelativeImportExtension) || function (path, preserveJsx, extraExtensions, ignoreCase) {
    if (typeof path === "string" && /^\.\.?\//.test(path)) {
        if (extraExtensions) {
            for (var extension in extraExtensions) {
                var suffix = path.slice(-extension.length);
                if (suffix === extension || ignoreCase && suffix.toLowerCase() === extension.toLowerCase()) {
                    var output = extraExtensions[extension];
                    return output === extension ? path : path.slice(0, -extension.length) + output;
                }
            }
        }
        return path.replace(/\.(tsx)$|((?:\.d)?)((?:\.[^./]+?)?)\.([cm]?)ts$/i, function (m, tsx, d, ext, cm) {
            return tsx ? preserveJsx ? ".jsx" : ".js" : d && (!ext || !cm) ? m : (d + ext + "." + cm.toLowerCase() + "js");
        });
    }
    return path;
};
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { isRecord } from "../../shared/data.js";
import { health } from "../../shared/health.js";
import { extensionPackageRoot, omoAiRoot } from "../../shared/paths.js";
/** Ask the host to resolve profiles, project overrides and fallbacks without altering a shared model registry. */
export async function loadSwarmCheck() {
    const runtime = process.env.OMO_SDK_ROOT ? join(process.env.OMO_SDK_ROOT, "..") : undefined;
    const root = runtime ? undefined : omoAiRoot();
    const dir = runtime ?? (root && join(root, "plugin/runtime"));
    if (!dir)
        return;
    try {
        const { modelChains } = await import(__rewriteRelativeImportExtension(pathToFileURL(join(dir, "category-coverage/index.js")).href));
        const { isQuickModel } = await import(__rewriteRelativeImportExtension(pathToFileURL(join(extensionPackageRoot(), "skills/swarm/scripts/quick.mjs")).href));
        if (typeof modelChains !== "function" || typeof isQuickModel !== "function")
            return;
        return (cwd, models, blocked) => {
            try {
                const result = modelChains({ cwd, models, env: process.env });
                if (!isRecord(result) || !Array.isArray(result.categories))
                    return false;
                const quick = result.categories.find(row => isRecord(row) && row.name === "quick");
                if (!isRecord(quick) || quick.status !== "resolved" || !Array.isArray(quick.runtime))
                    return false;
                return quick.runtime.length > 0 && quick.runtime.every(id => typeof id === "string" && isQuickModel(id) && !blocked.has(id));
            }
            catch (error) {
                health.recordError("swarm: resolve quick", error);
                return false;
            }
        };
    }
    catch (error) {
        health.recordError("swarm: native category coverage", error);
        return;
    }
}
