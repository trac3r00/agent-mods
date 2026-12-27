import { pathToFileURL } from "node:url";
import type { Seen } from "../church-transcribe/harness.ts";

const TAB = 7;
type Listener = (source: { tabId: number; isRootTarget: boolean }, method: string, params: unknown) => void;
interface Lease { release(): Promise<void> }
interface Coordinator {
	acquire(tabId: number, request: { maxWidth: number; maxHeight: number; format: "png"; frame(): void }): Promise<Lease>;
}

/** Chrome's side of one tab: a new debugger attachment starts without a stream and without listeners' replies. */
class Chrome {
	attachment = 1;
	running = "none";
	acks: number[] = [];
	readonly listeners = new Set<Listener>();
	getAttachmentId = () => String(this.attachment);
	retainTabAttachment = () => () => {};
	onEvent = (_tab: number, listener: Listener) => {
		this.listeners.add(listener);
		return { dispose: () => { this.listeners.delete(listener); } };
	};
	send = async (_tab: number, method: string, params?: { maxWidth?: number; sessionId?: number }) => {
		if (method === "Page.startScreencast") this.running = params?.maxWidth === 1000 ? "large" : "small";
		else if (method === "Page.stopScreencast") this.running = "none";
		else if (method === "Page.screencastFrameAck") this.acks.push(params?.sessionId ?? -1);
		else throw new Error(`unexpected command ${method}`);
		return {};
	};
}

export async function driveScreencast(file: string, schedules: readonly (readonly string[])[]): Promise<Seen[]> {
	const { ScreencastCoordinator } = await import(pathToFileURL(file).href) as { ScreencastCoordinator: new (cdp: Chrome) => Coordinator };
	const play = async (actions: readonly string[]): Promise<Seen> => {
		const chrome = new Chrome();
		const coordinator = new ScreencastCoordinator(chrome);
		const got = { video: 0, keepalive: 0 };
		let video: { on: number; lease: Lease } | undefined;
		let keepalive: { on: number; lease: Lease } | undefined;
		let old: Lease | undefined;
		let frames = 0;
		let shown = 0;
		const broken = new Set<string>();
		const take = async (who: "video" | "keepalive", size: number) => ({
			on: chrome.attachment,
			lease: await coordinator.acquire(TAB, { maxWidth: size, maxHeight: size, format: "png", frame: () => { got[who]++; } }),
		});
		for (const action of actions) {
			switch (action) {
				case "acquireVideo":
					if (video?.on === chrome.attachment) break;
					old = video?.lease ?? old;
					video = await take("video", 1000);
					break;
				case "acquireKeepalive":
					if (keepalive?.on !== chrome.attachment) keepalive = await take("keepalive", 10);
					break;
				case "releaseVideo": await video?.lease.release(); video = undefined; break;
				case "releaseKeepalive": await keepalive?.lease.release(); keepalive = undefined; break;
				case "releaseOldVideo": await old?.release(); old = undefined; break;
				case "reconnect":
					if (chrome.attachment === 2) break;
					chrome.attachment = 2;
					chrome.running = "none";
					shown = 0;
					break;
				case "frame":
					if (chrome.running === "none" || shown === 2) break;
					shown++;
					frames++;
					for (const listener of [...chrome.listeners]) {
						listener({ tabId: TAB, isRootTarget: true }, "Page.screencastFrame", { data: "", metadata: {}, sessionId: frames });
					}
					break;
				default: throw new Error(`unknown step ${action}`);
			}
			if (chrome.acks.length !== frames || chrome.acks.some((id, index) => id !== index + 1)) broken.add("everyFrameIsAcknowledgedOnce");
			const wanted = video?.on === chrome.attachment || keepalive?.on === chrome.attachment;
			if ((chrome.running !== "none") !== wanted) broken.add("streamRunsWhileWanted");
		}
		const state = {
			attachment: chrome.attachment, video: video?.on ?? 0, keepalive: keepalive?.on ?? 0, oldVideo: old !== undefined, running: chrome.running,
			frames, acks: chrome.acks.length, videoFrames: got.video, keepaliveFrames: got.keepalive,
		};
		return { state: Object.entries(state).map(([key, value]) => `${key}=${value}`).join(","), broken: [...broken] };
	};
	const seen: Seen[] = [];
	for (const actions of schedules) seen.push(await play(actions));
	return seen;
}
