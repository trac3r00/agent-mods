import type { Fault } from "../church-transcribe/fault.ts";

const file = "Sources/OpenUsage/Stores/ProviderRefreshDeadline.swift";

export const faults: readonly Fault[] = [
	{
		name: "late-result-answers-again", breaks: "answeredAtMostOnce", crashes: true,
		model: { from: "\tif (first !== \"waiting\") return;\n\tfirst = \"value1\";", to: "\tfirst = \"value1\";" },
		product: { file, from: "            if claimed { return false }\n", to: "" },
	},
	{
		name: "timed-out-work-keeps-running", breaks: "timedOutWorkIsCancelled",
		model: { from: "\tfirstAnswers = firstAnswers + 1;\n\tfirstCancelled = true;", to: "\tfirstAnswers = firstAnswers + 1;" },
		product: { file, from: "claim.claim() else { return }\n                    work.cancel()\n", to: "claim.claim() else { return }\n" },
	},
];
