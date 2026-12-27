let port = 0;
let open = false;
let live = false;
let closedPort = 0;
let kind = "none";
let request = "none";
let received = false;
let resent = false;
let starts = 0;
let settled = 0;
let worker = 1;
let encoding = 0;
let active = 0;
let finishedFrom = 0;

export function connect(): void {
	if (live || port === 3) return;
	port = port + 1;
	open = true;
	live = true;
	if (request === "waiting") {
		request = "pending";
		resent = true;
	}
}

export function sendStart(): void {
	if (!live || active !== 0 || request === "pending") return;
	kind = "start";
	request = "pending";
	received = false;
	resent = false;
	starts = 0;
	settled = 0;
}

export function sendStop(): void {
	if (!live || request === "pending") return;
	kind = "stop";
	request = "pending";
	received = false;
	resent = false;
	starts = 0;
	settled = 0;
}

export function hostReceives(): void {
	if (!open || received || request !== "pending") return;
	received = true;
	if (kind === "start") {
		starts = starts + 1;
		encoding = worker;
		active = worker;
	}
}

export function replyArrives(): void {
	if (!open || !received) return;
	received = false;
	if (request !== "pending") return;
	request = "done";
	settled = settled + 1;
}

export function disconnect(): void {
	if (!open) return;
	open = false;
	live = false;
	received = false;
	if (request === "pending" && kind === "stop" && !resent) {
		request = "waiting";
	} else if (request === "pending") {
		request = "lost";
		settled = settled + 1;
	}
}

export function closeIdleDocument(): void {
	if (!open || closedPort !== 0 || active !== 0 || request === "pending") return;
	closedPort = port;
	open = false;
	live = false;
	received = false;
}

export function lateDisconnectArrives(): void {
	if (closedPort === 0) return;
	const current = closedPort === port;
	closedPort = 0;
	if (current) live = false;
}

export function encoderFinishes(): void {
	if (encoding === 0 || finishedFrom !== 0) return;
	finishedFrom = encoding;
	encoding = 0;
}

export function finishedArrives(): void {
	if (finishedFrom === 0) return;
	const current = finishedFrom === worker;
	finishedFrom = 0;
	if (current) active = 0;
}

export function workerCrashes(): void {
	if (worker === 3) return;
	worker = worker + 1;
	encoding = 0;
	active = 0;
	if (received && request === "pending") {
		request = "failed";
		settled = settled + 1;
	}
}

export function believesTheRealPort(): boolean {
	return live === open;
}

export function noRequestWaitsOnADeadPort(): boolean {
	return open || request !== "pending";
}

export function startRunsAtMostOnce(): boolean {
	return starts <= 1;
}

export function settlesAtMostOnce(): boolean {
	return settled <= 1;
}

export function activeRecordingIsNotForgotten(): boolean {
	return encoding === 0 || active === encoding;
}
