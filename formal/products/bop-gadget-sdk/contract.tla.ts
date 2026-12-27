export let caller = "idle";
export let accepted = false;
export let depth = 0;
export let lost = false;
export let foreign = false;
export let heardIn = false;
export let textIn = false;
export let ending = "none";
export let pageRead = false;
let former = 0;
let heardSent = false;
let textSent = false;
let captioned = false;
let closing = false;

function push(terminal: boolean): void {
	if (depth < 8) depth = depth + 1;
	else if (terminal && accepted) lost = true;
}

function leaveTurn(): void {
	caller = "idle";
	heardIn = false;
	textIn = false;
	ending = "none";
	pageRead = false;
	heardSent = false;
	textSent = false;
	captioned = false;
	closing = false;
}

export function begin(): void {
	if (caller !== "idle") return;
	accepted = true;
	depth = 0;
	former = 0;
	caller = "recording";
}

export function beginRefused(): void {
	if (caller !== "idle") return;
	accepted = false;
	former = depth;
	push(true);
	caller = "refused";
}

export function uploadStalls(): void {
	if (caller !== "recording") return;
	push(true);
	caller = "refused";
}

export function release(): void {
	if (caller === "recording") {
		push(false);
		caller = "waiting";
	} else if (caller === "refused") {
		push(true);
		caller = "failed";
	}
}

export function heardArrives(): void {
	if (caller === "waiting" && ending === "none") heardIn = true;
}

export function textArrives(): void {
	if (caller === "waiting" && ending === "none") textIn = true;
}

export function doneArrives(): void {
	if (caller === "waiting" && ending === "none") ending = "done";
}

export function connectionDies(): void {
	if (caller === "waiting" && ending === "none") ending = "dead";
}

export function pageIsRead(): void {
	if (caller === "waiting" && textSent) pageRead = true;
}

export function poll(): void {
	if (caller !== "waiting" && caller !== "failed") return;
	if (caller === "waiting" && !closing) {
		if (heardIn && !heardSent) {
			push(false);
			heardSent = true;
		}
		if (textIn && !textSent) {
			push(false);
			textSent = true;
		}
		if (ending === "dead") {
			push(true);
			closing = true;
		} else if (ending === "done") {
			if (textSent && !captioned) {
				push(false);
				captioned = true;
			}
			if (!textSent || pageRead) {
				push(true);
				closing = true;
			}
		}
	}
	if (depth === 0) return;
	depth = depth - 1;
	if (former > 0) {
		former = former - 1;
		if (accepted) foreign = true;
		leaveTurn();
	} else if (caller === "failed" || (closing && depth === 0)) {
		leaveTurn();
	}
}

export function cancel(): void {
	if (caller === "idle") return;
	depth = 0;
	former = 0;
	leaveTurn();
}

export function acceptedTurnIsAlwaysAnswered(): boolean {
	return !lost;
}

export function acceptedTurnHearsOnlyItself(): boolean {
	return !foreign;
}
