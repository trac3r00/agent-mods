import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { isRecord } from "../../shared/data.ts";
import { health } from "../../shared/health.ts";
import { extensionPackageRoot, omoAiRoot } from "../../shared/paths.ts";
import type { ModelRef } from "./subscription-fallback.ts";

export type SwarmCheck = (cwd: string, models: readonly ModelRef[], blocked: ReadonlySet<string>) => boolean;

/** Ask the host to resolve profiles, project overrides and fallbacks without altering a shared model registry. */
export async function loadSwarmCheck(): Promise<SwarmCheck | undefined> {
	const runtime = process.env.OMO_SDK_ROOT ? join(process.env.OMO_SDK_ROOT, "..") : undefined;
	const root = runtime ? undefined : omoAiRoot();
	const dir = runtime ?? (root && join(root, "plugin/runtime"));
	if (!dir) return;
	try {
		const { modelChains } = await import(pathToFileURL(join(dir, "category-coverage/index.js")).href);
		const { isQuickModel } = await import(pathToFileURL(join(extensionPackageRoot(), "skills/swarm/scripts/quick.mjs")).href);
		if (typeof modelChains !== "function" || typeof isQuickModel !== "function") return;
		return (cwd, models, blocked) => {
			try {
				const result: unknown = modelChains({ cwd, models, env: process.env });
				if (!isRecord(result) || !Array.isArray(result.categories)) return false;
				const quick: unknown = result.categories.find(row => isRecord(row) && row.name === "quick");
				if (!isRecord(quick) || quick.status !== "resolved" || !Array.isArray(quick.runtime)) return false;
				return quick.runtime.length > 0 && quick.runtime.every(id => typeof id === "string" && isQuickModel(id) && !blocked.has(id));
			} catch (error) {
				health.recordError("swarm: resolve quick", error);
				return false;
			}
		};
	} catch (error) {
		health.recordError("swarm: native category coverage", error);
		return;
	}
}
