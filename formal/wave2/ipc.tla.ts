export let line = 1;
export let attempts = 0;
let sentHere = false;
let oldFrame = false;
let newFrame = false;
export let effects = 0;
let recorded = false;
let replies = 0;
export let settled = 0;
export let result = "open";

export function send(): void {
	if (line === 0 || sentHere) return;
	if (settled !== 0) return;
	sentHere = true;
	attempts = attempts + 1;
	newFrame = true;
}

export function execute(): void {
	if (!newFrame) return;
	newFrame = false;
	if (!recorded) effects = effects + 1;
	recorded = true;
	if (line !== 0) replies = replies + 1;
}

export function executeOld(): void {
	if (!oldFrame) return;
	oldFrame = false;
	if (!recorded) effects = effects + 1;
	recorded = true;
}

export function repeatReply(): void {
	if (replies !== 1) return;
	replies = 2;
}

export function receive(): void {
	if (replies === 0) return;
	replies = replies - 1;
	if (settled !== 0) return;
	settled = settled + 1;
	result = "done";
}

export function cancel(): void {
	if (settled !== 0) return;
	settled = settled + 1;
	result = attempts === 0 ? "none" : "unknown";
}

export function disconnect(): void {
	if (line !== 1) return;
	line = 0;
	oldFrame = newFrame;
	newFrame = false;
	replies = 0;
}

export function reconnect(): void {
	if (line !== 0) return;
	line = 2;
	sentHere = false;
}

export function effectAtMostOnce(): boolean {
	return effects <= 1;
}

export function settledAtMostOnce(): boolean {
	return settled <= 1;
}

export function resultIsHonest(): boolean {
	return (result !== "none" || effects === 0) && (result !== "done" || effects === 1);
}
