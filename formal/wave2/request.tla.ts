export let submitted = 0;
export let owner = 0;
let queued1 = false;
let queued2 = false;
export let sent1 = false;
export let sent2 = false;
export let resumes1 = 0;
export let resumes2 = 0;
export let claim1 = "open";
export let claim2 = "open";

export function submitFirst(): void {
	if (submitted !== 0) return;
	submitted = 1;
	owner = 1;
	queued1 = true;
}

export function submitSecond(): void {
	if (submitted !== 1) return;
	if (owner === 1) {
		resumes1 = resumes1 + 1;
		claim1 = sent1 ? "unknown" : "none";
	}
	submitted = 2;
	owner = 2;
	queued2 = true;
}

export function cancel(): void {
	if (owner === 1) {
		resumes1 = resumes1 + 1;
		claim1 = sent1 ? "unknown" : "none";
	}
	if (owner === 2) {
		resumes2 = resumes2 + 1;
		claim2 = sent2 ? "unknown" : "none";
	}
	owner = 0;
}

export function dispatchFirst(): void {
	if (!queued1) return;
	queued1 = false;
	if (owner !== 1) return;
	sent1 = true;
}

export function dispatchSecond(): void {
	if (!queued2) return;
	queued2 = false;
	if (owner !== 2) return;
	sent2 = true;
}

export function replyFirst(): void {
	const mine = owner === 1;
	if (!sent1 || !mine) return;
	if (owner === 2) {
		resumes2 = resumes2 + 1;
		claim2 = "value1";
	} else {
		resumes1 = resumes1 + 1;
		claim1 = "value1";
	}
	owner = 0;
}

export function replySecond(): void {
	if (!sent2) return;
	if (owner !== 2) return;
	resumes2 = resumes2 + 1;
	claim2 = "value2";
	owner = 0;
}

export function resumedAtMostOnce(): boolean {
	return resumes1 <= 1 && resumes2 <= 1;
}

export function settledExactlyWhenReleased(): boolean {
	return (submitted < 1 || (owner === 1) === (resumes1 === 0)) && (submitted < 2 || (owner === 2) === (resumes2 === 0));
}

export function noEffectClaimIsTrue(): boolean {
	return (claim1 !== "none" || !sent1) && (claim2 !== "none" || !sent2);
}

export function replyBelongsToRequest(): boolean {
	return claim2 !== "value1";
}
