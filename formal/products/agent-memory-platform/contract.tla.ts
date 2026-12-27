export let holder = "none";
export let lease = 0;
export let attempts = 0;
export let finished = 0;
export let waits = 0;
export let staleAccepted = false;
let lastClaim = "none";

function claim(worker: string): void {
	if (attempts === 3 || lease > 0) return;
	if (lease > 0) staleAccepted = true;
	lastClaim = worker;
	attempts = attempts + 1;
	holder = worker;
	lease = 2;
}

function heartbeat(worker: string): void {
	if (holder !== worker || lease === 0) return;
	if (lastClaim !== worker || lease === 0) staleAccepted = true;
	lease = 2;
}

function finish(worker: string): void {
	if (holder !== worker || lease === 0) return;
	if (lastClaim !== worker || lease === 0) staleAccepted = true;
	finished = finished + 1;
	holder = "none";
	lease = 0;
}

export function firstClaims(): void {
	claim("first");
}

export function secondClaims(): void {
	claim("second");
}

export function firstHeartbeat(): void {
	heartbeat("first");
}

export function secondHeartbeat(): void {
	heartbeat("second");
}

export function firstFinishes(): void {
	finish("first");
}

export function secondFinishes(): void {
	finish("second");
}

export function halfLeasePasses(): void {
	if (waits === 6) return;
	waits = waits + 1;
	if (lease > 0) lease = lease - 1;
}

export function onlyTheLeaseHolderIsHeard(): boolean {
	return !staleAccepted;
}

export function eachAttemptFinishesOnce(): boolean {
	return finished <= attempts;
}

export function aLiveLeaseHasOneHolder(): boolean {
	return lease === 0 || holder !== "none";
}
