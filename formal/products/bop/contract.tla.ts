export let record = "none";
export let posted = 0;
export let restarts = 0;
export let failedPasses = 0;
export let quiet = false;
export let woke = false;
let sending = false;
let onWire = false;

function admit(): void {
	record = "admitted";
	sending = true;
	onWire = false;
	if (quiet) woke = true;
}

export function producerSpeaks(): void {
	if (sending || record !== "none") return;
	if (quiet) record = "quiet";
	else admit();
}

export function passDiesBeforeCommit(): void {
	if (sending || record !== "none" || failedPasses === 2) return;
	failedPasses = failedPasses + 1;
}

export function quietHoursStart(): void {
	quiet = true;
}

export function quietHoursEnd(): void {
	quiet = false;
}

export function releasePass(): void {
	if (!sending && record === "quiet" && !quiet) admit();
}

export function messengerPosts(): void {
	if (!sending || onWire) return;
	onWire = true;
	posted = posted + 1;
}

export function receiptArrives(): void {
	if (!sending || !onWire) return;
	sending = false;
	record = "sent";
}

export function connectionBreaks(): void {
	if (!sending) return;
	sending = false;
	record = "uncertain";
}

export function serviceRestarts(): void {
	if (restarts === 2) return;
	restarts = restarts + 1;
	sending = false;
}

export function saidAtMostOnce(): boolean {
	return posted <= 1;
}

export function sentMeansPosted(): boolean {
	return record !== "sent" || posted === 1;
}

export function quietHoursAreKept(): boolean {
	return !woke;
}
