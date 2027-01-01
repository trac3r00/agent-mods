import { readFileSync } from "node:fs";
import { isRecord } from "../../shared/data.js";
export function traceVerdict(code, output, file) {
    let result;
    try {
        result = JSON.parse(output);
    }
    catch {
        return { status: "inconclusive", detail: `agent-tla returned no JSON verdict (exit ${code})` };
    }
    if (isRecord(result) && typeof result.at === "number" && Number.isSafeInteger(result.at) && result.at >= 0
        && typeof result.rule === "string" && result.rule.trim() && typeof result.detail === "string" && result.detail.trim()) {
        const detail = `${result.rule} at #${result.at}: ${result.detail}`.slice(0, 600);
        if (code === 2 && result.status === "inconclusive")
            return { status: "inconclusive", detail };
        let events;
        try {
            events = JSON.parse(readFileSync(file, "utf8"));
        }
        catch (error) {
            if (!(error instanceof SyntaxError))
                throw error;
            return { status: "inconclusive", detail: "invalid agent-tla trace JSON" };
        }
        if (Array.isArray(events) && result.at > 0) {
            if (code === 0 && result.status === "conformant" && result.at === events.length) {
                return { status: "conformant", detail: `recorded trace only; ${detail}` };
            }
            if (code === 1 && result.status === "violation" && result.at <= events.length)
                return { status: "violation", detail };
        }
    }
    return { status: "inconclusive", detail: "agent-tla exit and evidence disagree" };
}
/** Reads the actions of a TLC-style counterexample: `cancel`, `settle(1)`. The initial state is not an action. */
export function traceSteps(output) {
    return [...output.matchAll(/^State (\d+): <(.+)>$/gm)].flatMap(([, state, label = ""]) => state === "1" ? [] : [label.replace(/ line \d+, col \d+ to line \d+, col \d+ of module \w+$/, "").replace(/\(\)(?= |$)/, "")]);
}
