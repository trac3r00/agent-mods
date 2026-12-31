import { statSync } from "node:fs";
import { join } from "node:path";
import type { Models } from "./formal.ts";

export const MANIFEST = "formal/models.json";
export const REPLAYS = "formal/replays.json";

export function formalInputStamp(file: string): string {
	const info = statSync(file, { bigint: true, throwIfNoEntry: false });
	return info ? `${info.ino}:${info.ctimeNs}:${info.mtimeNs}:${info.size}` : "absent";
}

export function snapshot(root: string, models: Models, selected = [...models.keys()]) {
	const files = new Set([MANIFEST, REPLAYS, ...selected.flatMap(model => [model, ...models.get(model) ?? []])]);
	return new Map([...files].map(file => [file, formalInputStamp(join(root, file))]));
}

export function changedInputs(root: string, before: ReadonlyMap<string, string>): string[] {
	return [...before].filter(([file, was]) => formalInputStamp(join(root, file)) !== was).map(([file]) => file);
}
