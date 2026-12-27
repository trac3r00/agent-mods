import type { Fault } from "../church-transcribe/fault.ts";

export const faults: readonly Fault[] = [
	{
		name: "old-line-revives-the-deck", breaks: "deckIsOfflineWithoutLine",
		model: { from: "\toldEvent = false;\n}", to: "\toldEvent = false;\n\tdeckOnline = true;\n\tdeckPlace = place;\n\tdeckOnAir = onAir;\n\tdeckSlides = slides;\n}" },
		product: { file: "integrations/streamdeck/src/connection.ts", from: "\t\t\tif (session.signal.aborted) return;\n", to: "" },
	},
	{
		name: "key-stays-lit-after-clear", breaks: "settledDeckShowsWhatIsOnAir",
		model: { from: "\tif (known === 0) return;\n\tdeckOnline = true;\n\tdeckPlace = seenPlace;\n\tdeckOnAir = seenOnAir;", to: "\tif (known === 0) return;\n\tdeckOnline = true;\n\tdeckPlace = seenPlace;\n\tif (seenOnAir) deckOnAir = true;" },
		product: { file: "integrations/streamdeck/src/keys.ts", from: "const onAir = live.slide?.visible && live.slide.presentation", to: "const onAir = live.slide?.presentation" },
	},
];
