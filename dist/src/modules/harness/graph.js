import { createHash } from "node:crypto";
import { existsSync, realpathSync } from "node:fs";
import { isAbsolute, join, posix, relative, resolve } from "node:path";
import { isRecord } from "../../shared/data.js";
import { runCheck } from "../../shared/harness.js";
import { slashPath } from "../../shared/paths.js";
import { isRunnerSource, loadPlan, MANIFEST, REPLAYS, selectedModels } from "../intelligence/formal.js";
import { replayName } from "../intelligence/formal-replay.js";
const strings = (items) => Array.isArray(items) && items.every(item => typeof item === "string");
const fileNode = (item) => isRecord(item) && typeof item.path === "string"
    && typeof item.test === "boolean" && typeof item.runnable === "boolean" && strings(item.exports) && strings(item.uses);
function localPath(root, absolute) {
    const path = slashPath(relative(root, absolute));
    if (!path || isAbsolute(path) || path === ".." || path.startsWith("../"))
        throw new Error("Expected a file inside the Git checkout");
    return path;
}
function projectPlan(root, required) {
    if (!required && !existsSync(join(root, MANIFEST)))
        return;
    for (const file of [MANIFEST, REPLAYS]) {
        const full = join(root, file);
        if (existsSync(full))
            localPath(root, realpathSync(full));
    }
    return loadPlan(root);
}
function index(nodes) {
    const files = new Map(nodes.map(node => [node.path, node]));
    const users = new Map();
    const counts = new Map();
    for (const node of nodes)
        for (const target of node.uses) {
            const list = users.get(target) ?? [];
            list.push(node);
            users.set(target, list);
            if (node.test || files.get(target)?.test)
                continue;
            const from = posix.dirname(node.path), to = posix.dirname(target);
            if (from === to)
                continue;
            const key = `${from}\0${to}`;
            const edge = counts.get(key) ?? { from, to, count: 0 };
            edge.count++;
            counts.set(key, edge);
        }
    const boundaries = [...counts.values()].sort((a, b) => b.count - a.count || a.from.localeCompare(b.from) || a.to.localeCompare(b.to));
    return { files, users, boundaries };
}
function impact(path, graph, plan) {
    const file = graph.files.get(path);
    const direct = graph.users.get(path) ?? [];
    const selected = plan ? selectedModels(plan.models, [path]) : [];
    const parent = new Map();
    const chain = (start) => {
        const via = [start];
        for (let next = parent.get(start); next; next = parent.get(next))
            via.push(next);
        return via;
    };
    const tests = file?.runnable ? [[path]] : [];
    const queue = [path];
    let cycle;
    for (const target of queue) {
        for (const user of graph.users.get(target) ?? []) {
            if (user.path === path) {
                cycle ??= [path, ...chain(target)];
                continue;
            }
            if (parent.has(user.path))
                continue;
            parent.set(user.path, target);
            if (user.runnable)
                tests.push(chain(user.path));
            else
                queue.push(user.path);
        }
    }
    const candidates = [];
    if (plan)
        for (const [model, inputs] of plan.models) {
            if (selected.includes(model))
                continue;
            const mapped = new Set([model, ...inputs]);
            const source = queue.find(item => mapped.has(item) && !graph.files.get(item)?.test);
            if (source)
                candidates.push({ model, via: chain(source) });
        }
    return {
        path, indexed: !!file, exports: file?.exports ?? [], uses: file?.uses ?? [],
        usedBy: direct.filter(node => !node.runnable).map(node => node.path), cycle, tests,
        selected, candidates, selectsAll: path === MANIFEST || isRunnerSource(path),
    };
}
function describe(query, manifest) {
    const lines = [`${query.path}${query.indexed ? "" : " (not indexed)"}`];
    const add = (name, values) => {
        if (values.length)
            lines.push(`  ${name}: ${values.slice(0, 5).join(", ")}${values.length > 5 ? ` +${values.length - 5}` : ""}`);
    };
    add("exports", query.exports);
    add("uses", query.uses);
    add("used by", query.usedBy);
    if (query.cycle)
        add("cycle", [query.cycle.join(" -> ")]);
    add("tests", query.tests.map(path => path.join(" -> ")));
    if (manifest) {
        if (query.selectsAll)
            lines.push(`  selects all ${query.selected.length} models`);
        else
            add("selected", query.selected.length ? query.selected : ["none (unmapped)"]);
        add("review only", query.candidates.map(({ model, via }) => `${model} via ${via.join(" -> ")}`));
    }
    return lines.join("\n");
}
export async function graphOutput({ cwd, paths, json, requireManifest = false, run = runCheck, signal }) {
    const result = await run(["graph"], cwd, { signal });
    if (result.code !== 0)
        throw new Error(result.stderr.trim().split("\n")[0] || "Graph unavailable");
    const data = JSON.parse(result.stdout);
    if (!isRecord(data) || typeof data.root !== "string" || typeof data.fingerprint !== "string" ||
        !Array.isArray(data.nodes) || !data.nodes.every(fileNode))
        throw new Error("Invalid harness graph");
    const root = realpathSync(data.root), folder = realpathSync(cwd);
    if (requireManifest && root !== folder)
        throw new Error("Run --explain at the Git root");
    const plan = projectPlan(root, requireManifest);
    const graph = index(data.nodes);
    const targets = new Set(paths.map(path => localPath(root, resolve(folder, path))));
    const queries = [...targets].map(path => impact(path, graph, plan));
    const selected = new Set(queries.flatMap(query => query.selected));
    const contracts = plan ? [...plan.contracts].map(([model, contract]) => ({
        model, ...contract, inputs: plan.models.get(model),
    })) : [];
    const fingerprint = createHash("sha256").update(data.fingerprint).update(JSON.stringify(contracts)).digest("hex");
    const models = queries.length ? contracts.filter(contract => selected.has(contract.model)) : contracts;
    const scope = "Static JS/TS references, including test file literals. Candidates are not selected. No checks run.";
    if (json)
        return JSON.stringify({
            fingerprint, scope, manifest: !!plan, models, queries, boundaries: graph.boundaries,
            nodes: queries.length ? undefined : data.nodes,
        });
    const lines = [`Graph ${fingerprint.slice(0, 12)}: ${graph.files.size} files, ${plan ? `${contracts.length} models` : "no formal manifest"}. ${scope}`];
    if (queries.length)
        lines.push(...queries.map(query => describe(query, !!plan)));
    else
        for (const { from, to, count } of graph.boundaries.slice(0, 10))
            lines.push(`  ${from} -> ${to}: ${count}`);
    for (const model of models.slice(0, 10))
        lines.push(`  ${model.engine} ${model.model}${model.replay ? ` replay=${replayName(model.replay)}` : ""}`);
    if (models.length > 10 || (!queries.length && graph.boundaries.length > 10))
        lines.push("  Showing top 10 per list; use --json for the full graph.");
    return lines.join("\n");
}
export async function graphCommand(args) {
    try {
        if (args.some(arg => arg.startsWith("-") && arg !== "--json"))
            throw new Error("Usage: agent-mods graph [--json] [file ...]");
        const output = await graphOutput({ cwd: process.cwd(), paths: args.filter(arg => arg !== "--json"), json: args.includes("--json") });
        process.stdout.write(`${output}\n`);
        return 0;
    }
    catch (error) {
        console.error("graph:", error instanceof Error ? error.message : String(error));
        return 2;
    }
}
