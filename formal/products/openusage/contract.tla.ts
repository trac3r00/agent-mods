export let started = 0;
export let first = "idle";
export let second = "idle";
let firstRunning = false;
let secondRunning = false;
export let firstCancelled = false;
export let secondCancelled = false;
let firstAnswers = 0;
let secondAnswers = 0;

export function refresh(): void {
	if (started === 2 || first === "waiting") return;
	started = started + 1;
	if (started === 1) {
		first = "waiting";
		firstRunning = true;
	} else {
		second = "waiting";
		secondRunning = true;
	}
}

export function finishFirst(): void {
	if (!firstRunning) return;
	firstRunning = false;
	if (first !== "waiting") return;
	first = "value1";
	firstAnswers = firstAnswers + 1;
}

export function finishSecond(): void {
	if (!secondRunning) return;
	secondRunning = false;
	if (second !== "waiting") return;
	second = "value2";
	secondAnswers = secondAnswers + 1;
}

export function deadlineFirst(): void {
	if (first !== "waiting") return;
	first = "timedOut";
	firstAnswers = firstAnswers + 1;
	firstCancelled = true;
}

export function deadlineSecond(): void {
	if (second !== "waiting") return;
	second = "timedOut";
	secondAnswers = secondAnswers + 1;
	secondCancelled = true;
}

export function leaveFirst(): void {
	if (first !== "waiting") return;
	firstCancelled = true;
}

export function leaveSecond(): void {
	if (second !== "waiting") return;
	secondCancelled = true;
}

export function answeredAtMostOnce(): boolean {
	return firstAnswers <= 1 && secondAnswers <= 1;
}

export function timedOutWorkIsCancelled(): boolean {
	return (first !== "timedOut" || firstCancelled) && (second !== "timedOut" || secondCancelled);
}
