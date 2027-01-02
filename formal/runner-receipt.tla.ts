let reachable = true;
let stale = false;
let receipt = "none";
let notified = false;
let observed = 0;
let displayed = 0;

function publish(): void {
	if (receipt === "error" || (receipt === "none" && reachable && stale)) notified = true;
}

export function probeHost(up: boolean, expired: boolean): void {
	reachable = up;
	stale = expired;
	notified = false;
	publish();
}

export function collectExit(ok: boolean): void {
	if (receipt !== "none") return;
	receipt = ok ? "success" : "error";
	notified = false;
	publish();
}

export function completedExitWins(): boolean {
	return receipt === "none" || notified === (receipt === "error");
}

export function offlineAloneIsNotFailure(): boolean {
	return reachable || receipt === "error" || !notified;
}

export function deliverProbe(checkedAt: 1 | 2 | 3, up: boolean, active: boolean): void {
	if (active && checkedAt > observed) observed = checkedAt;
	if (!active || checkedAt < displayed) return;
	displayed = checkedAt;
	probeHost(up, false);
}

export function latestObservationWins(): boolean {
	return displayed === observed;
}
