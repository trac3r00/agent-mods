export let started = 0;
let pending = 0;
export let first = "idle";
export let second = "idle";
export let launches = 0;
export let stopped = 0;
let ready = false;
export let frames1 = 0;
export let frames2 = 0;
let oldHelperMayAnswer = false;

export function clean(): void {
	if (started === 2) return;
	started = started + 1;
	if (pending !== 0) {
		second = "busy";
		return;
	}
	pending = started;
	if (started === 1) first = "waiting";
	if (started === 2) second = "waiting";
	if (launches === stopped) {
		launches = launches + 1;
		ready = false;
	} else if (started === 2) {
		frames2 = 1;
	}
}

export function helperReady(): void {
	if (pending === 0 || ready) return;
	ready = true;
	if (pending === 1) frames1 = 1;
	if (pending === 2) frames2 = 1;
}

export function helperAnswers(): void {
	if (pending === 0 || !ready) return;
	if (pending === 1) first = "text1";
	if (pending === 2) second = "text2";
	pending = 0;
}

export function helperExits(): void {
	if (launches === stopped) return;
	if (pending === 1) first = "stopped";
	if (pending === 2) second = "stopped";
	pending = 0;
	ready = false;
	stopped = stopped + 1;
}

export function cancelFirst(): void {
	if (pending !== 1) return;
	first = "cancelled";
	oldHelperMayAnswer = frames1 === 1;
	pending = 0;
	ready = false;
	stopped = stopped + 1;
}

export function cancelSecond(): void {
	if (pending !== 2) return;
	second = "cancelled";
	pending = 0;
	ready = false;
	stopped = stopped + 1;
}

export function oldHelperAnswers(): void {
	if (!oldHelperMayAnswer) return;
	oldHelperMayAnswer = false;
}

export function answerBelongsToItsDictation(): boolean {
	return second !== "text1";
}

export function oneHelperAtATime(): boolean {
	return launches - stopped <= 1 && stopped <= launches;
}
