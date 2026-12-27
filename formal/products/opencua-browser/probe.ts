import { probeProduct } from "../church-transcribe/harness.ts";
import { driveScreencast } from "./driver.ts";
import { faults } from "./faults.ts";

const observe = ["attachment", "video", "keepalive", "oldVideo", "running", "frames", "acks", "videoFrames", "keepaliveFrames"];

await probeProduct(import.meta.dir, observe, faults, "the extension's ScreencastCoordinator kept one acknowledged stream through a debugger reconnect", (product, cases) =>
	driveScreencast(product.source("apps/extension/src/browser-driver/screencast-coordinator.ts"), cases.map(({ actions }) => actions)));
