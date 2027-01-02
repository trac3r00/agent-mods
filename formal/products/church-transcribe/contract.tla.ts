export let captured = 0;
let acked = 0;
export let waiting = 0;
export let sent = 0;
let arrived = 0;
let told = 0;
export let delivered = 0;
let online = true;
let lines = 1;
export let fileOpen = false;
export let onDisk = 0;
export let firstOnDisk = 0;
let endsAfter = 0;
let owed = 0;

export function capture(): void {
	if (captured === 3) return;
	captured = captured + 1;
	waiting = waiting + 1;
	if (!fileOpen) return;
	onDisk = onDisk + 1;
	if (firstOnDisk === 0) firstOnDisk = captured;
}

export function send(): void {
	if (!online || sent === waiting) return;
	sent = sent + 1;
}

export function hostSave(): void {
	if (!online || arrived === told + sent) return;
	arrived = arrived + 1;
	if (acked - told + arrived > delivered) delivered = acked - told + arrived;
}

export function confirm(): void {
	if (!online || arrived === told) return;
	const fresh = arrived - told;
	acked = acked + fresh;
	waiting = waiting - fresh;
	sent = sent - fresh;
	told = arrived;
	if (fileOpen && told >= endsAfter) {
		fileOpen = false;
		onDisk = 0;
		firstOnDisk = 0;
	}
}

export function disconnect(): void {
	if (!online) return;
	online = false;
	sent = 0;
	arrived = 0;
	told = 0;
	fileOpen = true;
	onDisk = waiting;
	firstOnDisk = waiting === 0 ? 0 : acked + 1;
}

export function reconnect(): void {
	if (online || lines === 3) return;
	lines = lines + 1;
	online = true;
	endsAfter = waiting;
	owed = captured;
	if (waiting === 0) {
		fileOpen = false;
		onDisk = 0;
		firstOnDisk = 0;
	}
}

export function undeliveredSoundIsOnDisk(): boolean {
	return (online && acked >= owed) || (fileOpen && (waiting === 0 || (firstOnDisk <= acked + 1 && firstOnDisk + onDisk === captured + 1)));
}

export function forgottenSoundWasDelivered(): boolean {
	return captured - waiting <= delivered;
}
