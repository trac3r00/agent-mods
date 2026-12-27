import { existsSync, statSync } from "node:fs";
import { join } from "node:path";
import type { ExtensionAPI, ExtensionContext } from "@code-yeongyu/senpi";
import type { checkModel, Models } from "./formal.ts";
import type { VerdictCache } from "./formal-cache.ts";
import { productAt, type ProductId } from "./formal-product-list.ts";
import type { ProductContract } from "./formal-product.ts";
import type { HostSlot } from "./formal-slot.ts";

const MANIFEST = "formal/models.json";
/** The session waits for this hook, so it does little and defers the rest to the next turn or the CLI. */
const BUDGET_MS = 10_000;
const MAX_LOAD_PER_CORE = 2;

/** Product checks run while someone is working in that product: less time, and only on a calmer host. */
const PRODUCT_MS = 5_000;
const PRODUCT_LOAD_PER_CORE = 1.5;
const REUSE_MS = 10 * 60_000;

function stamp(file: string): string {
	const info = statSync(file, { bigint: true, throwIfNoEntry: false });
	return info ? `${info.ino}:${info.ctimeNs}:${info.mtimeNs}:${info.size}` : "absent";
}

const stamps = (files: readonly string[]) => new Map(files.map((file) => [file, stamp(file)]));

function snapshot(root: string, models: Models) {
	const files = new Set([MANIFEST, ...[...models].flatMap(([model, sources]) => [model, ...sources])]);
	return new Map([...files].map((file) => [file, stamp(join(root, file))]));
}

function changed(root: string, before: ReadonlyMap<string, string>): string[] {
	return [...before].filter(([file, was]) => stamp(join(root, file)) !== was).map(([file]) => file);
}

function report(pi: ExtensionAPI, content: string): void {
	pi.sendMessage({ customType: "agent-mods.formal", content, display: true }, { triggerTurn: false });
}

async function trusted(ctx: ExtensionContext) {
	return ctx.refreshProjectTrust ? ctx.refreshProjectTrust() : ctx.isProjectTrusted();
}

async function limits(root: string, maxLoad = MAX_LOAD_PER_CORE): Promise<{ slot: Pick<HostSlot, "acquire" | "release">; cache?: VerdictCache }> {
	const { HostSlot } = await import("./formal-slot.ts");
	const { VerdictCache } = await import("./formal-cache.ts");
	return { slot: new HostSlot({ maxLoad }), cache: new VerdictCache(root) };
}

interface Watched { readonly product: ProductId; readonly root: string; readonly before?: ReadonlyMap<string, string>; readonly problem?: string }

/** Which directories are products, and where their contracts are. */
export interface ProductPlace {
	locate(cwd: string): ProductId | undefined;
	load(id: ProductId): Promise<ProductContract>;
}

const installed: ProductPlace = {
	locate: productAt,
	load: async (id) => (await import("./formal-product.ts")).loadProduct(id),
};

async function watchProduct(product: ProductId, root: string, place: ProductPlace): Promise<Watched> {
	try {
		const { productFiles } = await import("./formal-product.ts");
		return { product, root, before: stamps(productFiles(await place.load(product), root)) };
	} catch (error) {
		return { product, root, problem: error instanceof Error ? error.message : String(error) };
	}
}

/** `pending` keeps the old baseline, so the product is selected again at the end of the next turn. */
async function endProduct({ product, root, before, problem }: Watched, ctx: ExtensionContext, id: string, check: typeof checkModel | undefined,
	limit: typeof limits, place: ProductPlace): Promise<{ text?: string; pending?: boolean }> {
	const current = () => ctx.sessionManager.getSessionId() === id;
	const unclear = (reason: string) => ({ text: `unified-TLA [inconclusive] product=${product}\n${reason}` });
	if (before && ![...before].some(([file, was]) => stamp(file) !== was)) return {};
	try {
		if (!await trusted(ctx) || !current()) return {};
		if (!before) return unclear(problem ?? "the product contract could not be read");
		const { checkProduct } = await import("./formal-product.ts");
		const { slot } = await limit(root, PRODUCT_LOAD_PER_CORE);
		try {
			const result = await checkProduct(await place.load(product), {
				root, signal: ctx.signal, slot, check, automatic: true, modelMs: PRODUCT_MS, probeMs: PRODUCT_MS, reuseMs: REUSE_MS,
				active: async () => await trusted(ctx) && current(),
			});
			return { text: result?.text, pending: result?.status === "deferred" };
		} finally {
			slot.release();
		}
	} catch (error) {
		return ctx.signal?.aborted || !current() || !ctx.isProjectTrusted() ? {} : unclear(error instanceof Error ? error.message : String(error));
	}
}

export function registerFormal(pi: ExtensionAPI, check?: typeof checkModel, shared?: typeof limits, place: ProductPlace = installed): void {
	const sessions = new Map<string, ReadonlyMap<string, string>>();
	const watched = new Map<string, Watched>();
	/** The last notice of each open product session that would otherwise repeat every turn. */
	const notices = new Map<string, { text?: string }>();
	pi.on("agent_start", async (_event, ctx) => {
		if (!ctx.isProjectTrusted?.()) return;
		const id = ctx.sessionManager.getSessionId();
		if (!existsSync(join(ctx.cwd, MANIFEST))) {
			const product = place.locate(ctx.cwd);
			if (!product || watched.has(id)) return;
			const notice = notices.get(id) ?? {};
			notices.set(id, notice);
			const next = await watchProduct(product, ctx.cwd, place);
			if (notices.get(id) === notice && id === ctx.sessionManager.getSessionId()) watched.set(id, next);
			return;
		}
		if (sessions.has(id)) return;
		try {
			const { loadModels } = await import("./formal.ts");
			if (ctx.signal?.aborted || id !== ctx.sessionManager.getSessionId() || sessions.has(id)) return;
			sessions.set(id, snapshot(ctx.cwd, loadModels(ctx.cwd)));
		} catch {
			sessions.set(id, new Map());
		}
	});
	pi.on("session_shutdown", (_event, ctx) => {
		if (sessions.size) sessions.delete(ctx.sessionManager.getSessionId());
		if (watched.size) watched.delete(ctx.sessionManager.getSessionId());
		if (notices.size) notices.delete(ctx.sessionManager.getSessionId());
	});
	pi.on("agent_end", async (event, ctx) => {
		if ((!sessions.size && !watched.size) || event.willRetry) return;
		const id = ctx.sessionManager.getSessionId();
		const product = watched.get(id);
		const notice = notices.get(id);
		if (product && notice) {
			watched.delete(id);
			if (event.aborted || ctx.signal?.aborted || !ctx.isProjectTrusted()) return;
			const { text, pending } = await endProduct(product, ctx, id, check, shared ?? limits, place);
			if (notices.get(id) !== notice) return;
			if (pending) watched.set(id, product);
			const repeats = pending || !product.before;
			if (text && !(repeats && text === notice.text)) report(pi, text);
			notice.text = repeats ? text : undefined;
		}
		const before = sessions.get(id);
		sessions.delete(id);
		if (!before || event.aborted || ctx.signal?.aborted || !ctx.isProjectTrusted()) return;
		const root = ctx.cwd;
		try {
			const edits = before.size ? changed(root, before) : [MANIFEST];
			if (!edits.length || !await trusted(ctx)) return;
			const { loadPlan, selectedModels } = await import("./formal.ts");
			const plan = loadPlan(root);
			if (!selectedModels(plan.models, edits).length) return;
			const { verify } = await import("./unified-tla.ts");
			const limit = shared ?? (check ? undefined : limits);
			const use = await limit?.(root);
			const baseline = snapshot(root, plan.models);
			const result = await verify(plan, {
				root, signal: ctx.signal, changed: edits, check, ...use, budgetMs: BUDGET_MS,
				active: async () => await trusted(ctx) && ctx.sessionManager.getSessionId() === id,
				stale: () => changed(root, baseline).length > 0,
			}).finally(() => use?.slot.release());
			if (result?.rows.length) report(pi, result.text);
			if (result?.rows.some(row => row.status === "deferred")) sessions.set(id, before);
		} catch (error) {
			if (!ctx.signal?.aborted && ctx.sessionManager.getSessionId() === id && ctx.isProjectTrusted()) {
				report(pi, `unified-TLA [inconclusive] ${error instanceof Error ? error.message : String(error)}`);
			}
		}
	});
}
