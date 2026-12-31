import { checkModel, selectedModels } from "./formal.js";
import { replayName } from "./formal-replay.js";
const CHECK_MS = 30_000;
export async function verify(plan, options) {
    const { check = checkModel, changed, active, stale, cache, slot, budgetMs = 120_000, ...settings } = options;
    const rows = [];
    const inactive = async () => (active && !await active()) || settings.signal?.aborted;
    const run = async (model, contract, timeoutMs) => {
        try {
            return await check(model, contract.python ? {
                ...settings, timeoutMs, python: contract.python,
                beforeCoverage: async () => !await inactive() && !stale?.(),
            } : { ...settings, timeoutMs });
        }
        catch (error) {
            return { status: "inconclusive", detail: error instanceof Error ? error.message : String(error) };
        }
    };
    let started;
    let deferred;
    for (const model of selectedModels(plan.models, changed)) {
        if (await inactive())
            return;
        if (stale?.())
            throw new Error("inputs changed during verification; rerun");
        const contract = plan.contracts.get(model);
        if (!contract)
            throw new Error(`Missing contract: ${model}`);
        const key = () => cache?.key(model, plan.models.get(model) ?? [], contract);
        const seen = key();
        const known = seen && cache?.get(model, seen);
        if (known) {
            rows.push({ model, ...contract, status: "bounded", detail: `${known} (cached)` });
            continue;
        }
        if (slot && !deferred) {
            deferred = await slot.acquire();
            if (await inactive())
                return;
            if (stale?.())
                throw new Error("inputs changed during verification; rerun");
        }
        started ??= performance.now();
        const remaining = Math.ceil(budgetMs - (performance.now() - started));
        if (!deferred && remaining <= 0)
            deferred = "the time budget for this run is used up";
        if (deferred) {
            rows.push({ model, ...contract, status: "deferred", detail: `not checked: ${deferred}` });
            continue;
        }
        const before = key();
        let result = await run(model, contract, Math.min(settings.timeoutMs ?? CHECK_MS, remaining));
        if (before && result.status === "bounded") {
            if (key() === before && !stale?.())
                cache?.set(model, before, result.detail);
            else
                result = { status: "inconclusive", detail: "inputs changed during verification; rerun" };
        }
        rows.push({ model, ...contract, ...result });
    }
    if ((active && !await active()) || settings.signal?.aborted)
        return;
    if (stale?.())
        throw new Error("inputs changed during verification; rerun");
    const counts = { bounded: 0, violation: 0, inconclusive: 0, conformant: 0, deferred: 0 };
    for (const row of rows)
        counts[row.status]++;
    const status = !rows.length ? "skipped" : counts.violation ? "violation" : counts.inconclusive ? "inconclusive" : counts.deferred ? "deferred"
        : !counts.conformant ? "bounded" : counts.bounded ? "passed" : "conformant";
    const summary = rows.length ? Object.entries(counts).filter(([key, n]) => (key !== "conformant" && key !== "deferred") || n).map(([key, n]) => `${n} ${key}`).join(", ") : "no mapped changes";
    const lines = rows.map(row => {
        const property = row.property ? ` ${row.engine === "agent-tla" ? "trace" : "contract"}=${row.property}` : "";
        const parts = row.combines.length ? ` combines=${row.combines.join(",")}` : "";
        const replay = row.replay ? ` replay=${replayName(row.replay)}` : "";
        return `${row.engine} ${row.model} [${row.status}]${property}${parts}${replay} ${row.detail}`;
    });
    const text = [`unified-TLA [${status}] ${summary}`, ...lines].join("\n");
    return { status, rows, text };
}
