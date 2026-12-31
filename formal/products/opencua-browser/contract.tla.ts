export let attachment = 1;
export let video = 0;
export let keepalive = 0;
export let oldVideo = false;
export let running = "none";
let listening = false;
let shown = 0;
export let frames = 0;
export let acks = 0;
export let videoFrames = 0;
export let keepaliveFrames = 0;

export function acquireVideo(): void {
	if (video === attachment) return;
	if (video !== 0) oldVideo = true;
	video = attachment;
	running = "large";
	listening = true;
}

export function acquireKeepalive(): void {
	if (keepalive === attachment) return;
	keepalive = attachment;
	listening = true;
	if (video !== attachment) running = "small";
}

export function releaseVideo(): void {
	if (video === 0) return;
	if (video === attachment) running = keepalive === attachment ? "small" : "none";
	video = 0;
}

export function releaseKeepalive(): void {
	if (keepalive === 0) return;
	if (keepalive === attachment && video !== attachment) running = "none";
	keepalive = 0;
}

export function releaseOldVideo(): void {
	if (!oldVideo) return;
	oldVideo = false;
}

export function reconnect(): void {
	if (attachment === 2) return;
	attachment = 2;
	running = "none";
	listening = false;
	shown = 0;
}

export function frame(): void {
	if (running === "none" || shown === 2) return;
	shown = shown + 1;
	frames = frames + 1;
	if (!listening) return;
	acks = acks + 1;
	if (video === attachment) videoFrames = videoFrames + 1;
	if (keepalive === attachment) keepaliveFrames = keepaliveFrames + 1;
}

export function everyFrameIsAcknowledgedOnce(): boolean {
	return acks === frames;
}

export function streamRunsWhileWanted(): boolean {
	return (running !== "none") === (video === attachment || keepalive === attachment);
}
