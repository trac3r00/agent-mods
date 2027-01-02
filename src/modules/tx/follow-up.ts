import type { ExtensionAPI, ExtensionContext } from "@code-yeongyu/senpi";
import { requestBody } from "./context.ts";
import { refused } from "./delivery.ts";
import { mask } from "./detect.ts";
import { correction, restrictedVerification, type Policy } from "./flow.ts";
import { categoriesFrom } from "./routing.ts";

interface Gap {
	readonly reason: string;
	readonly checking: boolean;
	readonly repeated: boolean;
}

export function registerFollowThrough(pi: ExtensionAPI) {
	let pending: { readonly session: string; readonly policy: Policy } | undefined;
	const clear = () => { pending = undefined; };
	pi.on("agent_before_settle", (event, ctx) => {
		if (!pending || pending.session !== ctx.sessionManager.getSessionId() || ctx.signal?.aborted) return;
		const result = correction(event, pending.policy, (raw, reason, checking) =>
			deliveryPrompt(pi, raw, { reason, checking, repeated: false }));
		if (result) clear();
		return result;
	});
	pi.on("agent_settled", clear);
	pi.on("session_abort", clear);
	return {
		clear,
		arm(ctx: ExtensionContext, policy: Policy) {
			if (policy.flow !== "answer" && policy.flow !== "plan" && !policy.review && ctx.sessionManager?.getSessionId)
				pending = { session: ctx.sessionManager.getSessionId(), policy };
		},
	};
}

export function deliveryPrompt(pi: ExtensionAPI, raw: string, gap: Gap): string {
	const request = mask(requestBody(raw));
	const lines = [
		gap.reason,
		"Compare the original request and corrections item by item with actual results. Identify the first unmet requirement and formulate a concrete next action and a check that could disprove success.",
		"Continue only missing authorized work now. Recheck after changes. If already satisfied, show the evidence instead of repeating work. Stop for a blocker, missing permission or uncertain effects. Never replay them.",
	];
	const skill = gap.checking ? "max-test" : "max-build";
	if (!refused(request, skill) && !refused(request, "skills") && !refused(request, "스킬") &&
		!(gap.checking && restrictedVerification(request)) &&
		pi.getCommands?.().some(c => c.source === "skill" && c.name.replace(/^skill:/, "") === skill))
		lines.push(`Use ${skill} if applicable and permitted; reuse loaded instructions, not a nested workflow.`);
	if (gap.repeated && !refused(request, "high effort")) {
		lines.push("Last automatic retry. Change approach and use high effort if permitted within the current budget. Explicitly report any remaining gap; do not claim completion.");
		if (pi.getActiveTools?.().includes("task") && !["ultrabrain", "delegation", "delegate", "subagents", "위임", "서브에이전트"].some(name => refused(request, name))) {
			const available = categoriesFrom(pi.getAllTools());
			const lane = ["ultrabrain", "deep"].find(name => available.some(c => c.name === name) && !refused(request, name));
			if (lane) lines.push(`If permitted and useful, ask task category ${lane} for an independent check of that gap. Verify its answer yourself.`);
		}
	}
	lines.push("Keep all original limits. No new spending, side effects, scope or permissions. Report evidence and remaining blockers.");
	return lines.join("\n");
}
