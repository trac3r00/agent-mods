export let attempts = 0;
export let rows = 0;
export let before = 0;
export let links = 0;
export let listed = 0;
export let outcome = "none";
export let failedAt = "none";
export let lost = false;
let phase = "idle";

export function submit(): void {
	if (phase !== "idle" || attempts === 3) return;
	attempts = attempts + 1;
	before = rows;
	lost = false;
	failedAt = "none";
	outcome = "pending";
	phase = "inserting";
}

export function insertCommits(): void {
	if (phase !== "inserting") return;
	rows = rows + 1;
	phase = "linking";
}

export function insertRejected(): void {
	if (phase !== "inserting") return;
	failedAt = "insert";
	outcome = "error";
	phase = "idle";
}

export function insertResponseLost(): void {
	if (phase !== "inserting") return;
	rows = rows + 1;
	lost = true;
	failedAt = "insert";
	outcome = "error";
	phase = "idle";
}

export function linkCommits(): void {
	if (phase !== "linking") return;
	links = links + 1;
	listed = rows;
	outcome = "created";
	phase = "idle";
}

export function linkRejected(): void {
	if (phase !== "linking") return;
	listed = rows;
	failedAt = "link";
	outcome = "created";
	phase = "idle";
}

export function createdSetlistExistsAndIsListed(): boolean {
	return outcome !== "created" || (rows === before + 1 && listed === rows);
}

export function failedLinkKeepsTheSetlist(): boolean {
	return failedAt !== "link" || outcome === "created";
}

export function answeredRejectionCreatesNothing(): boolean {
	return outcome !== "error" || lost || rows === before;
}
