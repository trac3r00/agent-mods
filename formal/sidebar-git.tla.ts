let visible = true;
let pending = false;
let cooling = false;
let reading = false;
let generation = 0;
let snapshot = 0;
let displayed = 0;
let invalidStart = false;

export function change(): void {
	pending = true;
	if (generation < 3) generation = generation + 1;
}

export function hide(): void { visible = false; }
export function show(): void { visible = true; }
export function elapsed(): void { cooling = false; }

export function tick(): void {
	if (visible && pending && !cooling && !reading) {
		invalidStart = !visible || cooling || reading;
		reading = true;
		snapshot = generation;
		cooling = true;
		pending = false;
	}
}

export function completeGitRefresh(): void {
	if (reading) {
		reading = false;
		displayed = snapshot;
	}
}

export function trailingReadPreserved(): boolean {
	return !invalidStart && (generation === displayed || (reading && generation === snapshot) || pending);
}
