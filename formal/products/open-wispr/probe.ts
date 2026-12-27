import { join } from "node:path";
import { probeProduct } from "../church-transcribe/harness.ts";
import { faults } from "./faults.ts";

const observe = ["started", "first", "second", "launches", "stopped", "frames1", "frames2"];

await probeProduct(import.meta.dir, observe, faults, "the app's LocalCleanupWorker never gave a late helper answer to another dictation", async (product, cases) => {
	const { scratch, source } = product;
	const driver = join(scratch, "driver");
	const swiftc = (...args: string[]) => product.run(["swiftc", "-swift-version", "5", "-target", "arm64-apple-macosx26.0", "-suppress-warnings", "-parse-as-library", "-module-cache-path", join(scratch, "modules"), ...args]);
	await swiftc("-emit-library", "-static", "-emit-module", "-module-name", "OpenWisprCore", "-emit-module-path", join(scratch, "OpenWisprCore.swiftmodule"), "-o", join(scratch, "libOpenWisprCore.a"),
		source("Sources/OpenWisprCore/SpeechLanguagePreferences.swift"), source("Sources/OpenWisprCore/WhisperTranscription.swift"));
	await swiftc("-I", scratch, "-L", scratch, "-lOpenWisprCore", "-o", driver,
		source("Sources/OpenWispr/LocalCleanupWorker.swift"), source("Sources/OpenWispr/ResidentWhisperWorker.swift"), product.driver("driver.swift"));
	return product.drive([driver], cases);
});
