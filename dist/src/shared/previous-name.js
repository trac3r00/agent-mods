import { existsSync, lstatSync, renameSync, symlinkSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { extensionDataDir, PACKAGE_NAME, PREVIOUS_NAME, resolveAgentDir } from "./paths.js";
/**
 * Moves the data folders of the previous name. A link stays at the old path because sessions started
 * before the update keep writing there. When both folders hold data neither is touched.
 */
export function moveOldData(agentDir = resolveAgentDir(), home = homedir()) {
    const moved = [];
    const state = join(home, ".local", "state");
    for (const [old, next] of [
        [join(agentDir, PREVIOUS_NAME), extensionDataDir(agentDir)],
        [join(state, PREVIOUS_NAME), join(state, PACKAGE_NAME)],
    ]) {
        if (!lstatSync(old, { throwIfNoEntry: false })?.isDirectory() || existsSync(next))
            continue;
        renameSync(old, next);
        symlinkSync(resolve(next), old, process.platform === "win32" ? "junction" : "dir");
        moved.push(next);
    }
    return moved;
}
