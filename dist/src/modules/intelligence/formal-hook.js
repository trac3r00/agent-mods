import { existsSync, statSync } from "node:fs";
import { join } from "node:path";
import { productAt } from "./formal-product-list.js";
const MANIFEST = "formal/models.json";
/** The session waits for this hook, so it does little and defers the rest to the next turn or the CLI. */
const BUDGET_MS = 10_000;
const MAX_LOAD_PER_CORE = 2;
/** Product checks run while someone is working in that product: less time, and only on a calmer host. */
const PRODUCT_MS = 5_000;
const PRODUCT_LOAD_PER_CORE = 1.5;
const REUSE_MS = 10 * 60_000;
function stamp(file) {
    const info = statSync(file, { bigint: true, throwIfNoEntry: false });
    return info ? `${info.ino}:${info.ctimeNs}:${info.mtimeNs}:${info.size}` : "absent";
}
const stamps = (files) => new Map(files.map((file) => [file, stamp(file)]));
function snapshot(root, models) {
    const files = new Set([MANIFEST, ...[...models].flatMap(([model, sources]) => [model, ...sources])]);
    return new Map([...files].map((file) => [file, stamp(join(root, file))]));
}
function changed(root, before) {
    return [...before].filter(([file, was]) => stamp(join(root, file)) !== was).map(([file]) => file);
}
function report(pi, content) {
    pi.sendMessage({ customType: "agent-mods.formal", content, display: true }, { triggerTurn: false });
}
async function trusted(ctx) {
    return ctx.refreshProjectTrust ? ctx.refreshProjectTrust() : ctx.isProjectTrusted();
}
async function limits(root, maxLoad = MAX_LOAD_PER_CORE) {
    const { HostSlot } = await import("./formal-slot.js");
    const { VerdictCache } = await import("./formal-cache.js");
    return { slot: new HostSlot({ maxLoad }), cache: new VerdictCache(root) };
}
const installed = {
    locate: productAt,
    load: async (id) => (await import("./formal-product.js")).loadProduct(id),
};
async function watchProduct(product, root, place) {
    try {
        const { productFiles } = await import("./formal-product.js");
        return { product, root, before: stamps(productFiles(await place.load(product), root)) };
    }
    catch (error) {
        return { product, root, problem: error instanceof Error ? error.message : String(error) };
    }
}
/** `pending` keeps the old baseline, so the product is selected again at the end of the next turn. */
async function endProduct({ product, root, before, problem }, ctx, id, check, limit, place) {
    const current = () => ctx.sessionManager.getSessionId() === id;
    const unclear = (reason) => ({ text: `unified-TLA [inconclusive] product=${product}\n${reason}` });
    if (before && ![...before].some(([file, was]) => stamp(file) !== was))
        return {};
    try {
        if (!await trusted(ctx) || !current())
            return {};
        if (!before)
            return unclear(problem ?? "the product contract could not be read");
        const { checkProduct } = await import("./formal-product.js");
        const { slot } = await limit(root, PRODUCT_LOAD_PER_CORE);
        try {
            const result = await checkProduct(await place.load(product), {
                root, signal: ctx.signal, slot, check, automatic: true, modelMs: PRODUCT_MS, probeMs: PRODUCT_MS, reuseMs: REUSE_MS,
                active: async () => await trusted(ctx) && current(),
            });
            return { text: result?.text, pending: result?.status === "deferred" };
        }
        finally {
            slot.release();
        }
    }
    catch (error) {
        return ctx.signal?.aborted || !current() || !ctx.isProjectTrusted() ? {} : unclear(error instanceof Error ? error.message : String(error));
    }
}
export function registerFormal(pi, check, shared, place = installed) {
    const sessions = new Map();
    const watched = new Map();
    /** The last notice of each open product session that would otherwise repeat every turn. */
    const notices = new Map();
    pi.on("agent_start", async (_event, ctx) => {
        if (!ctx.isProjectTrusted?.())
            return;
        const id = ctx.sessionManager.getSessionId();
        if (!existsSync(join(ctx.cwd, MANIFEST))) {
            const product = place.locate(ctx.cwd);
            if (!product || watched.has(id))
                return;
            const notice = notices.get(id) ?? {};
            notices.set(id, notice);
            const next = await watchProduct(product, ctx.cwd, place);
            if (notices.get(id) === notice && id === ctx.sessionManager.getSessionId())
                watched.set(id, next);
            return;
        }
        if (sessions.has(id))
            return;
        try {
            const { loadModels } = await import("./formal.js");
            if (ctx.signal?.aborted || id !== ctx.sessionManager.getSessionId() || sessions.has(id))
                return;
            sessions.set(id, snapshot(ctx.cwd, loadModels(ctx.cwd)));
        }
        catch {
            sessions.set(id, new Map());
        }
    });
    pi.on("session_shutdown", (_event, ctx) => {
        if (sessions.size)
            sessions.delete(ctx.sessionManager.getSessionId());
        if (watched.size)
            watched.delete(ctx.sessionManager.getSessionId());
        if (notices.size)
            notices.delete(ctx.sessionManager.getSessionId());
    });
    pi.on("agent_end", async (event, ctx) => {
        if ((!sessions.size && !watched.size) || event.willRetry)
            return;
        const id = ctx.sessionManager.getSessionId();
        const product = watched.get(id);
        const notice = notices.get(id);
        if (product && notice) {
            watched.delete(id);
            if (event.aborted || ctx.signal?.aborted || !ctx.isProjectTrusted())
                return;
            const { text, pending } = await endProduct(product, ctx, id, check, shared ?? limits, place);
            if (notices.get(id) !== notice)
                return;
            if (pending)
                watched.set(id, product);
            const repeats = pending || !product.before;
            if (text && !(repeats && text === notice.text))
                report(pi, text);
            notice.text = repeats ? text : undefined;
        }
        const before = sessions.get(id);
        sessions.delete(id);
        if (!before || event.aborted || ctx.signal?.aborted || !ctx.isProjectTrusted())
            return;
        const root = ctx.cwd;
        try {
            const edits = before.size ? changed(root, before) : [MANIFEST];
            if (!edits.length || !await trusted(ctx))
                return;
            const { loadPlan, selectedModels } = await import("./formal.js");
            const plan = loadPlan(root);
            if (!selectedModels(plan.models, edits).length)
                return;
            const { verify } = await import("./unified-tla.js");
            const limit = shared ?? (check ? undefined : limits);
            const use = await limit?.(root);
            const baseline = snapshot(root, plan.models);
            const result = await verify(plan, {
                root, signal: ctx.signal, changed: edits, check, ...use, budgetMs: BUDGET_MS,
                active: async () => await trusted(ctx) && ctx.sessionManager.getSessionId() === id,
                stale: () => changed(root, baseline).length > 0,
            }).finally(() => use?.slot.release());
            if (result?.rows.length)
                report(pi, result.text);
            if (result?.rows.some(row => row.status === "deferred"))
                sessions.set(id, before);
        }
        catch (error) {
            if (!ctx.signal?.aborted && ctx.sessionManager.getSessionId() === id && ctx.isProjectTrusted()) {
                report(pi, `unified-TLA [inconclusive] ${error instanceof Error ? error.message : String(error)}`);
            }
        }
    });
}
