export let captured = 0;
export let kept = 0;
export let connected = true;
let lines = 1;
export let sent = 0;
let arrived = 0;
export let saved = 0;
export let copies = 0;
export let acked = 0;
export let stopping = false;
export let done = false;

export function capture(): void {
	if (stopping || captured === 2) return;
	captured = captured + 1;
}

export function keepLocally(): void {
	if (done) return;
	kept = captured;
}

export function stop(): void {
	stopping = true;
}

export function send(): void {
	if (done || !connected || sent === captured) return;
	sent = sent + 1;
}

export function hostSave(): void {
	if (!connected || arrived === sent) return;
	arrived = arrived + 1;
	if (arrived <= saved) return;
	saved = arrived;
	copies = copies + 1;
}

export function acknowledge(): void {
	if (!connected || arrived === 0) return;
	acked = arrived;
}

export function disconnect(): void {
	if (done || !connected) return;
	connected = false;
}

export function reconnect(): void {
	if (done || connected || lines === 2) return;
	lines = 2;
	connected = true;
	sent = acked;
	arrived = acked;
}

export function finish(): void {
	if (!stopping) return;
	if (acked !== captured && kept !== captured) return;
	done = true;
}

export function acknowledgedIsSaved(): boolean {
	return acked <= saved;
}

export function savedExactlyOnceInOrder(): boolean {
	return copies === saved;
}

export function finishLosesNothing(): boolean {
	return !done || saved === captured || kept === captured;
}
