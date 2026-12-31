import { createHash } from "node:crypto";
import { readFileSync, realpathSync, statSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { isRecord, readJson, writeJsonAtomic } from "../../shared/data.js";
import { bestEffort } from "./formal-process.js";
import { installation } from "./formal-tools.js";
import { formalStateDir } from "./formal-slot.js";
/** Bump when the checker arguments or the reading of its output change. */
const FORMAT = "1";
const summary = /^\d+ states? generated, [1-9]\d* distinct states? found, 0 states? left on queue\.$/;
const sha = (value) => createHash("sha256").update(value).digest("hex");
function content(file) {
    try {
        return sha(readFileSync(file));
    }
    catch (error) {
        if (error.code === "ENOENT")
            return "absent";
        throw error;
    }
}
function engine() {
    const install = installation("tla-ts");
    return [install.node, install.entry, join(install.dir, "package.json")].map((path) => {
        const file = realpathSync(path);
        const { ino, size, mtimeNs, ctimeNs } = statSync(file, { bigint: true });
        return [file, ino, size, mtimeNs, ctimeNs].join(":");
    });
}
/** TLA-ts lets the nearest tsconfig.json and package.json decide how a model compiles. */
function settings(file) {
    const found = [];
    for (let dir = dirname(file);; dir = dirname(dir)) {
        for (const name of ["tsconfig.json", "package.json"]) {
            const path = join(dir, name);
            const hash = content(path);
            if (hash === "absent")
                continue;
            if (name === "tsconfig.json" && /"extends"/.test(readFileSync(path, "utf8")))
                return undefined;
            found.push(`${path}:${hash}`);
        }
        if (dir === dirname(dir))
            return found;
    }
}
/**
 * Remembers completed searches only. Counterexamples and incomplete checks always run again.
 * Limited to self-contained TLA-ts models on the managed checker: every input of those is known.
 */
export class VerdictCache {
    root;
    dir;
    constructor(root, dir = join(formalStateDir(), "verdicts")) {
        this.root = root;
        this.dir = dir;
    }
    /** Undefined when some input of this check cannot be identified. */
    key(model, inputs, contract) {
        if (contract.engine !== "TLA-ts" || process.env.OMO_TLA_BIN)
            return undefined;
        const file = resolve(this.root, model);
        try {
            if (/\b(?:import|require)\b|\bfrom\s*["'`]|\/\/\/\s*</.test(readFileSync(file, "utf8")))
                return undefined;
            const compile = settings(realpathSync(file));
            if (!compile)
                return undefined;
            return sha(JSON.stringify([
                FORMAT, process.platform, process.arch, engine(), compile, model, contract,
                [model, ...inputs].map((input) => [input, content(resolve(this.root, input))]),
            ]));
        }
        catch {
            return undefined;
        }
    }
    get(model, key) {
        const value = readJson(this.path(model), undefined);
        return isRecord(value) && value.key === key && typeof value.detail === "string" && summary.test(value.detail) ? value.detail : undefined;
    }
    set(model, key, detail) {
        bestEffort(() => writeJsonAtomic(this.path(model), { key, detail }));
    }
    /** One file per checkout and model, so a new verdict replaces the old one. */
    path(model) {
        return join(this.dir, `${sha(JSON.stringify([realpathSync(this.root), model]))}.json`);
    }
}
