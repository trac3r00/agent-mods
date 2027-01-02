let started = 0;
let cleanupAttempts = 0;
let settled = false;
let cancelled = false;
let atCancel = 0;
let finished = false;

export function acquire(): void {
	if (cancelled || finished || started === 2 || started !== cleanupAttempts) return;
	started = started + 1;
}

export function cancel(): void {
	if (cancelled) return;
	atCancel = started;
	cancelled = true;
}

export function visitReturnsOrThrows(): void {
	if (started > cleanupAttempts) settled = true;
}

export function attemptCleanup(): void {
	if (!settled) return;
	cleanupAttempts = cleanupAttempts + 1;
	settled = false;
}

export function finishMatrix(): void {
	if (started === cleanupAttempts && (cancelled || started === 2)) finished = true;
}

export function noDispatchAfterCancellation(): boolean {
	return !cancelled || started === atCancel;
}

export function serialOwnership(): boolean {
	return cleanupAttempts <= started && started <= cleanupAttempts + 1 && (!finished || started === cleanupAttempts);
}
