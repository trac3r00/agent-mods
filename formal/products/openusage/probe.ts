import { join } from "node:path";
import { probeProduct } from "../church-transcribe/harness.ts";
import { faults } from "./faults.ts";

const observe = ["started", "first", "second", "firstCancelled", "secondCancelled"];

await probeProduct(import.meta.dir, observe, faults, "the app's ProviderRefreshDeadline answered each refresh once and cancelled a provider that ran past its deadline", async (product, cases) => {
	const driver = join(product.scratch, "driver");
	await product.run(["swiftc", "-swift-version", "6", "-parse-as-library", "-module-cache-path", join(product.scratch, "modules"), "-o", driver,
		product.source("Sources/OpenUsage/Stores/ProviderRefreshDeadline.swift"), product.driver("driver.swift")]);
	return product.drive([driver], cases);
});
