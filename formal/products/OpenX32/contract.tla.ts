export let mixer = 0;
export let shown = 0;
let phase = "none";
let ours = true;
let want = 0;
let doubted = 0;
let resent = 0;
export let question = "none";
let answer = 0;
let open = false;
export let missed = false;

function hear(value: number, answered: boolean): void {
	if (phase === "none") {
		shown = value;
	} else if (value === want) {
		if (phase !== "settling") phase = "none";
		shown = value;
	} else if (answered) {
		if (phase === "settling") return;
		phase = "doubt";
		doubted = value;
	} else {
		want = value;
		ours = false;
		phase = "settling";
		resent = 0;
		shown = value;
	}
}

export function pressArrives(): void {
	want = 1 - shown;
	shown = want;
	mixer = want;
	ours = true;
	phase = "settling";
	resent = 0;
	missed = false;
}

export function pressIsLost(): void {
	want = 1 - shown;
	shown = want;
	ours = true;
	phase = "settling";
	resent = 0;
	missed = false;
}

export function deskTurns(): void {
	if (question === "replied") return;
	mixer = 1 - mixer;
	const answered = open;
	open = false;
	hear(mixer, answered);
}

export function mixerReplies(): void {
	if (question !== "asked") return;
	question = "replied";
	answer = mixer;
}

export function replyArrives(): void {
	if (question !== "replied") return;
	question = "none";
	const answered = open;
	open = false;
	hear(answer, answered);
}

export function waitResendArrives(): void {
	if (phase === "none" || question !== "none") return;
	if (phase !== "doubt") {
		phase = "asked";
		question = "asked";
		open = true;
	} else if (ours && resent < 2) {
		resent = resent + 1;
		phase = "settling";
		mixer = want;
	} else {
		phase = "none";
		shown = doubted;
		if (ours) missed = true;
	}
}

export function waitResendIsLost(): void {
	if (phase === "none" || question !== "none") return;
	if (phase !== "doubt") {
		phase = "asked";
		question = "asked";
		open = true;
	} else if (ours && resent < 2) {
		resent = resent + 1;
		phase = "settling";
	} else {
		phase = "none";
		shown = doubted;
		if (ours) missed = true;
	}
}

export function settledScreenMatchesMixer(): boolean {
	return phase !== "none" || question !== "none" || shown === mixer;
}

export function resendsAreBounded(): boolean {
	return resent <= 2;
}
