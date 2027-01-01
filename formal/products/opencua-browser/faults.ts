import type { Fault } from "../church-transcribe/fault.ts";

const file = "apps/extension/src/browser-driver/screencast-coordinator.ts";

export const faults: readonly Fault[] = [
	{
		name: "old-lease-ends-new-stream", breaks: "everyFrameIsAcknowledgedOnce",
		model: { from: "\toldVideo = false;\n}\n\nexport function reconnect", to: "\toldVideo = false;\n\tlistening = false;\n}\n\nexport function reconnect" },
		product: { file, from: "if (this.entries.get(tabId) === owned) await", to: "await" },
	},
	{
		name: "one-ack-per-consumer", breaks: "everyFrameIsAcknowledgedOnce",
		model: { from: "\tif (keepalive === attachment) keepaliveFrames = keepaliveFrames + 1;", to: "\tif (keepalive === attachment) keepaliveFrames = keepaliveFrames + 1;\n\tif (keepalive === attachment && video === attachment) acks = acks + 1;" },
		product: { file, from: "consumer.frame?.(frame);", to: "consumer.frame?.(frame); if (created.requests.size > 1 && consumer.maxWidth > 100) void this.cdp.send(tabId, \"Page.screencastFrameAck\", { sessionId: frame.sessionId });" },
	},
];
