import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { isRecord } from "../../shared/data.ts";

export interface Checkpoint {
	readonly file: string;
	readonly mtimeMs: number;
	readonly raw: Readonly<Record<string, unknown>> & { readonly nodes: readonly unknown[] };
}

interface CachedCheckpoint {
	readonly stamp: string;
	readonly checkpoint: Checkpoint | undefined;
	readonly chars: number;
}

export const CHECKPOINT_CACHE = { directories: 4, runs: 2_000, chars: 8_000_000 } as const;

const RUN_FIELDS = ["schemaVersion", "runId", "name", "status", "parentSessionId", "rootSessionId", "createdAt", "startedAt", "updatedAt", "completedAt"];
const NODE_FIELDS = ["id", "label", "state", "taskId", "route", "error", "output", "createdAt", "startedAt"];
const cache = new Map<string, Map<string, CachedCheckpoint>>();

const pick = (raw: Record<string, unknown>, fields: readonly string[]): Record<string, unknown> =>
	Object.fromEntries(fields.filter((field) => raw[field] !== undefined).map((field) => [field, raw[field]]));

function parseCheckpoint(path: string, file: string, stamp: string, mtimeMs: number): CachedCheckpoint {
	const raw: unknown = JSON.parse(readFileSync(path, "utf8"));
	if (!isRecord(raw) || raw.schemaVersion !== 1 || !Array.isArray(raw.nodes)) return { stamp, checkpoint: undefined, chars: 0 };
	const kept = { ...pick(raw, RUN_FIELDS), nodes: raw.nodes.map((node: unknown) => isRecord(node) ? pick(node, NODE_FIELDS) : node) };
	return { stamp, checkpoint: { file, mtimeMs, raw: kept }, chars: JSON.stringify(kept).length };
}

/**
 * The DAG run checkpoints in `dir`, in directory order. OmO keeps every finished run and the dashboard asks several
 * times per tick, so a file is parsed again only after it changed. The stamp includes the change time and the mode:
 * revoked access and a same-size rewrite with its modified time restored must both be noticed. Runs past the cache limits are read
 * every time, since evicting the oldest would miss on every scan of a larger folder.
 */
export function readCheckpoints(dir: string): Checkpoint[] {
	const known = cache.get(dir);
	cache.delete(dir);
	if (!existsSync(dir)) return [];
	const current = new Map<string, CachedCheckpoint>();
	const found: Checkpoint[] = [];
	let chars = 0;
	for (const file of readdirSync(dir).filter((name) => name.endsWith(".json"))) {
		const path = join(dir, file);
		try {
			const { mtimeNs, ctimeNs, size, ino, mode } = statSync(path, { bigint: true });
			const stamp = `${mtimeNs}:${ctimeNs}:${size}:${ino}:${mode}`;
			const previous = known?.get(file);
			const entry = previous?.stamp === stamp ? previous : parseCheckpoint(path, file, stamp, Number(mtimeNs) / 1e6);
			if (entry.checkpoint) found.push(entry.checkpoint);
			if (current.size >= CHECKPOINT_CACHE.runs || chars + entry.chars > CHECKPOINT_CACHE.chars) continue;
			current.set(file, entry);
			chars += entry.chars;
		} catch {
			continue;
		}
	}
	cache.set(dir, current);
	for (const oldest of cache.keys()) {
		if (cache.size <= CHECKPOINT_CACHE.directories) break;
		cache.delete(oldest);
	}
	return found;
}
