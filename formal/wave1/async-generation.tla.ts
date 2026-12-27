let started = 0;
let current = 0;
let pending1 = false;
let pending2 = false;
let revoked1 = false;
let revoked2 = false;
let held = 0;
let stalePublished = false;

export function start(): void {
	if (started === 2) return;
	if (started === 1) revoked1 = true;
	started = started + 1;
	current = started;
	held = held + 1;
	if (started === 1) pending1 = true;
	else pending2 = true;
}

export function cancel(): void {
	if (started >= 1) revoked1 = true;
	if (started === 2) revoked2 = true;
	current = 0;
}

function settle(request: number, revoked: boolean): void {
	held = held - 1;
	if (request !== current) return;
	if (revoked) stalePublished = true;
}

export function settleFirst(): void {
	if (!pending1) return;
	pending1 = false;
	settle(1, revoked1);
}

export function settleSecond(): void {
	if (!pending2) return;
	pending2 = false;
	settle(2, revoked2);
}

export function revokedNeverPublishes(): boolean {
	return !stalePublished;
}

export function heldOncePerPending(): boolean {
	return held === (pending1 ? 1 : 0) + (pending2 ? 1 : 0);
}
