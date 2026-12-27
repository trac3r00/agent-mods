import type { Fault } from "./fault.ts";

export const faults: readonly Fault[] = [
	{
		name: "file-removed-on-reconnect", breaks: "undeliveredSoundIsOnDisk",
		model: { from: "\towed = captured;\n\tif (waiting === 0) {", to: "\towed = captured;\n\tif (waiting >= 0) {" },
		product: { file: "crates/ct-desktop/src/backlog.rs", from: "        if self.kept.is_empty() {\n            self.remove_file();", to: "        if true {\n            self.remove_file();" },
	},
	{
		name: "new-sound-not-written", breaks: "undeliveredSoundIsOnDisk",
		model: { from: "\tif (!fileOpen) return;\n\tonDisk = onDisk + 1;", to: "\tif (captured > 0) return;\n\tonDisk = onDisk + 1;" },
		product: { file: "crates/ct-desktop/src/backlog.rs", from: "self.kept.iter().rev().take(1)", to: "self.kept.iter().rev().take(0)" },
	},
];
