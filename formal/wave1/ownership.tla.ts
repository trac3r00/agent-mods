let owner = 1;
let phase = "running";
let resultOwner = 0;
let cancelled = false;

export function handoff(): void {
	if (phase === "running" && owner === 1) owner = 2;
}

export function cancel(): void {
	if (phase !== "running") return;
	phase = "cancelled";
	cancelled = true;
}

function complete(worker: number): void {
	if (worker !== owner) return;
	if (phase !== "running") return;
	phase = "completed";
	resultOwner = worker;
}

export function completeFirst(): void {
	complete(1);
}

export function completeSecond(): void {
	complete(2);
}

export function onlyCurrentOwnerReports(): boolean {
	return resultOwner === 0 || resultOwner === owner;
}

export function cancellationIsFinal(): boolean {
	return !cancelled || phase === "cancelled";
}
