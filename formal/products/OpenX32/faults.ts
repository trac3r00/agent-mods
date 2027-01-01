import type { Fault } from "../church-transcribe/fault.ts";

const file = "src/confirm.rs";

export const faults: readonly Fault[] = [
	{
		name: "stale-reply-settles-new-press", breaks: "settledScreenMatchesMixer",
		model: { from: "\t\tif (phase !== \"settling\") phase = \"none\";", to: "\t\tphase = \"none\";" },
		product: { file, from: "            if !matches!(s.phase, Phase::Settling) {\n                self.0.remove(addr);\n            }", to: "            self.0.remove(addr);" },
	},
	{
		name: "resends-without-limit", breaks: "resendsAreBounded",
		model: { from: "resent < 2) {\n\t\tresent = resent + 1;\n\t\tphase = \"settling\";\n\t} else", to: "resent < 3) {\n\t\tresent = resent + 1;\n\t\tphase = \"settling\";\n\t} else" },
		product: { file, from: "const RESENDS: u8 = 2;", to: "const RESENDS: u8 = 9;" },
	},
];
