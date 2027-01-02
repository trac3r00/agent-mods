export let dialog = false;
export let waited = 0;
export let requests = 0;
export let sent = 0;
export let reviewed = 0;
export let unreviewed = 0;
export let early = false;
export let leaked = false;
let replaced = 0;
let windowLeft = 0;
let sinceReview = 0;

export function submitForm(): void {
	if (requests === 3) return;
	requests = requests + 1;
	if (dialog) return;
	dialog = true;
	waited = 0;
}

export function pageSaves(): void {
	if (requests === 3) return;
	requests = requests + 1;
	if (windowLeft > 0) {
		sent = sent + 1;
		unreviewed = unreviewed + 1;
		if (reviewed === 0 || sinceReview > 10) leaked = true;
		return;
	}
	if (dialog) replaced = replaced + 1;
	dialog = true;
	waited = 0;
}

export function secondPasses(): void {
	if (dialog && waited < 3) waited = waited + 1;
	if (windowLeft > 0) windowLeft = windowLeft - 1;
	if (reviewed > 0 && sinceReview < 11) sinceReview = sinceReview + 1;
}

export function pressUpdate(): void {
	if (!dialog || waited < 3) return;
	if (waited < 3) early = true;
	dialog = false;
	waited = 0;
	sent = sent + 1;
	reviewed = reviewed + 1;
	windowLeft = 11;
	sinceReview = 0;
}

export function pressCancel(): void {
	if (!dialog) return;
	dialog = false;
	waited = 0;
}

export function pressEscape(): void {
	if (!dialog && replaced === 0) return;
	if (!dialog) replaced = replaced - 1;
	dialog = false;
	waited = 0;
}

export function everySaveWasReviewedOrFollowsAReview(): boolean {
	return !leaked && sent === reviewed + unreviewed && (unreviewed === 0 || reviewed > 0);
}

export function reviewTakesThreeSeconds(): boolean {
	return !early;
}
