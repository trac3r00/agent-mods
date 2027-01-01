import type { Fault } from "../church-transcribe/fault.ts";

const file = "Sources/OpenWispr/LocalCleanupWorker.swift";

export const faults: readonly Fault[] = [
	{
		name: "old-helper-answers-new-dictation", breaks: "answerBelongsToItsDictation",
		model: { from: "\toldHelperMayAnswer = false;\n}", to: "\toldHelperMayAnswer = false;\n\tif (pending === 2 && ready) second = \"text1\";\n}" },
		product: {
			file,
			from: "    private func receive(_ reply: CleanupWorkerWire.Reply, generation current: UInt64) {\n        guard generation == current else { return }\n",
			to: "    private func receive(_ reply: CleanupWorkerWire.Reply, generation current: UInt64) {\n",
		},
	},
	{
		name: "cancelled-helper-keeps-running", breaks: "oneHelperAtATime",
		model: { from: "\toldHelperMayAnswer = frames1 === 1;\n\tpending = 0;\n\tready = false;\n\tstopped = stopped + 1;", to: "\toldHelperMayAnswer = frames1 === 1;\n\tpending = 0;\n\tready = false;\n\tlaunches = launches + 1;" },
		product: { file, from: "        child?.terminate()\n", to: "" },
	},
];
