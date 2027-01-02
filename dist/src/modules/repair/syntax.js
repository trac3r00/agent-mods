import { execFile } from "node:child_process";
import { readFileSync } from "node:fs";
import { promisify } from "node:util";
const run = promisify(execFile);
export async function checkRepairSyntax(path, node) {
    if (typeof Bun !== "undefined") {
        new Bun.Transpiler({ loader: "js" }).transformSync(readFileSync(path, "utf8"));
        return;
    }
    if (node === "path") {
        const { stdout } = await run("node", ["-p", "typeof Bun"]);
        if (stdout.trim() !== "undefined")
            throw new Error("no parser available: `node` on PATH is Bun");
    }
    await run(node === "current" ? process.execPath : "node", ["--check", path]);
}
