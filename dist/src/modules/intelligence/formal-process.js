import { spawn } from "node:child_process";
import { constants, setPriority } from "node:os";
import { stripVTControlCharacters } from "node:util";
/** For steps whose failure must not change a verdict, such as lowering a priority or saving a cache entry. */
export function bestEffort(action) {
    try {
        action();
        return true;
    }
    catch {
        return false;
    }
}
const windows = process.platform === "win32";
/** Kills the whole tree: checkers and test tools start their own children (a JVM, a test binary). */
function killTree(pid) {
    if (windows) {
        spawn("taskkill", ["/pid", String(pid), "/T", "/F"], { stdio: "ignore", windowsHide: true }).on("error", () => process.kill(pid));
        return;
    }
    try {
        process.kill(-pid, "SIGKILL");
    }
    catch (error) {
        if (error.code !== "ESRCH")
            throw error;
    }
}
/** Runs one program without a shell, at low priority, and settles only after it has exited. */
export function runFormalProcess({ executable, args, cwd, env, signal, timeoutMs, maxOutput = 256 * 1024, inherit, graceMs = 0 }) {
    if (signal?.aborted)
        return Promise.resolve({ code: undefined, stdout: "", stderr: "", failure: "cancelled" });
    return new Promise((done) => {
        const child = spawn(executable, args, { cwd, env, stdio: inherit ? ["ignore", "inherit", "inherit"] : ["ignore", "pipe", "pipe"], detached: !windows, windowsHide: true });
        let failure;
        let code;
        let force;
        const text = { stdout: "", stderr: "" };
        const stop = (reason) => {
            if (failure)
                return;
            failure = reason;
            const { pid } = child;
            if (!pid)
                return;
            if (!graceMs)
                return killTree(pid);
            child.kill("SIGTERM");
            force = setTimeout(() => killTree(pid), graceMs);
        };
        const cancel = () => stop("cancelled");
        const timer = timeoutMs ? setTimeout(() => stop("timeout"), timeoutMs) : undefined;
        signal?.addEventListener("abort", cancel, { once: true });
        for (const name of ["stdout", "stderr"]) {
            child[name]?.setEncoding("utf8").on("data", (chunk) => {
                text[name] += chunk;
                if (text[name].length > maxOutput) {
                    text[name] = text[name].slice(0, maxOutput);
                    stop("output limit");
                }
            });
        }
        child.on("error", (error) => { code = error.code; });
        child.on("exit", () => {
            if (!failure)
                return;
            clearTimeout(force);
            if (graceMs && child.pid)
                killTree(child.pid);
            for (const name of ["stdout", "stderr"])
                child[name]?.destroy();
        });
        child.on("close", (exit) => {
            clearTimeout(timer);
            signal?.removeEventListener("abort", cancel);
            done({ code: code ?? exit ?? undefined, ...text, failure });
        });
        const { pid } = child;
        if (pid)
            bestEffort(() => setPriority(pid, constants.priority.PRIORITY_BELOW_NORMAL));
    });
}
export const plainText = ({ stdout, stderr }) => stripVTControlCharacters(`${stdout}\n${stderr}`).trim();
