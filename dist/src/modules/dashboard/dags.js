import { dirname, join } from "node:path";
import { isRecord } from "../../shared/data.js";
import { readCheckpoints } from "../activity/checkpoints.js";
function timestamp(raw) {
    const value = typeof raw === "string" ? Date.parse(raw) : Number.NaN;
    return Number.isFinite(value) ? value : undefined;
}
/** Native schemaVersion 1 checkpoints, not wake-channel liveness (which cannot tell success). */
export function rosterDags(taskDirs, sessionId, now = Date.now()) {
    const runs = new Map();
    for (const tasks of taskDirs) {
        const checkpoints = readCheckpoints(join(dirname(tasks), "dag", "runs")).sort((a, b) => a.file < b.file ? -1 : 1);
        for (const { raw } of checkpoints) {
            if (raw.parentSessionId !== sessionId || typeof raw.runId !== "string" || typeof raw.status !== "string")
                continue;
            const startedAt = timestamp(raw.startedAt);
            const endedAt = timestamp(raw.completedAt);
            const updatedAt = timestamp(raw.updatedAt) ?? timestamp(raw.createdAt);
            if (["completed", "failed", "cancelled"].includes(raw.status) && (updatedAt === undefined || now - updatedAt > 2 * 3_600_000))
                continue;
            if (runs.has(raw.runId))
                continue;
            runs.set(raw.runId, {
                id: raw.runId, ...(typeof raw.name === "string" ? { name: raw.name } : {}), state: raw.status,
                progress: raw.nodes.length ? raw.nodes.filter((node) => isRecord(node) && ["completed", "succeeded", "done", "failed", "cancelled", "skipped"].includes(String(node.state))).length / raw.nodes.length : 0,
                ...(startedAt !== undefined ? { startedAt } : {}), ...(endedAt !== undefined ? { endedAt } : {}),
                nodes: raw.nodes.flatMap((node) => {
                    if (!isRecord(node) || typeof node.id !== "string" || typeof node.state !== "string")
                        return [];
                    const route = isRecord(node.route) ? node.route : undefined;
                    const agent = route?.kind === "category" ? route.category : route?.kind === "agent" ? route.agent : undefined;
                    return [{
                            id: node.id, state: node.state,
                            ...(typeof node.label === "string" ? { name: node.label } : {}),
                            ...(typeof node.taskId === "string" ? { taskId: node.taskId } : {}),
                            ...(typeof agent === "string" ? { agent } : {}),
                        }];
                }),
            });
        }
    }
    return [...runs.values()];
}
