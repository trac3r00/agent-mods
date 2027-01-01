interface Fault { readonly remove: string; readonly put?: string; readonly breaks: string }

/** Each fault removes one guard from a contract. The checker must find a schedule that breaks the named invariant. */
export const faults: Readonly<Record<string, Readonly<Record<string, Fault>>>> = {
	"formal/wave1/async-generation.tla.ts": {
		"publish without checking the generation": { remove: "	if (request !== current) return;\n", breaks: "revokedNeverPublishes" },
		"cancel keeps the request current": { remove: "	current = 0;\n}", put: "}", breaks: "revokedNeverPublishes" },
		"a stale completion keeps its resource": {
			remove: "	held = held - 1;\n	if (request !== current) return;\n",
			put: "	if (request !== current) return;\n	held = held - 1;\n", breaks: "heldOncePerPending",
		},
	},
	"formal/wave1/sqlite-recovery.tla.ts": {
		"retry without reading the receipt": { remove: "	if (!receipt) {\n", put: "	{\n", breaks: "effectAtMostOnce" },
		"commit the effect without its receipt": { remove: "		stagedReceipt = true;\n", breaks: "receiptMatchesEffect" },
		"reply before the commit": { remove: "if (!open || !committed) return;", put: "if (!open) return;", breaks: "acknowledgedIsDurable" },
	},
	"formal/wave1/ownership.tla.ts": {
		"accept a result from a former owner": { remove: "	if (worker !== owner) return;\n", breaks: "onlyCurrentOwnerReports" },
		"complete after cancellation": { remove: "	if (phase !== \"running\") return;\n	phase = \"completed\";", put: "	phase = \"completed\";", breaks: "cancellationIsFinal" },
	},
};
