let rows = 0;
let linked = false;
let listed = false;
let phase = "idle";
let outcome = "none";
let uncertain = false;
let attempts = 0;

export function submit(): void {
	if (phase !== "idle" || outcome === "complete" || attempts === 3) return;
	attempts = attempts + 1;
	phase = "inserting";
	outcome = "pending";
}

export function insertCommits(): void {
	if (phase !== "inserting") return;
	if (rows === 0) rows = rows + 1;
	phase = "linking";
}

export function insertRejected(): void {
	if (phase !== "inserting") return;
	phase = "idle";
	outcome = uncertain ? "unknown" : "failed";
}

export function linkCommits(): void {
	if (phase !== "linking") return;
	linked = true;
	listed = true;
	phase = "idle";
	outcome = "complete";
}

export function linkCommitsUnseen(): void {
	if (phase !== "linking") return;
	linked = true;
	uncertain = true;
	phase = "idle";
	outcome = "unknown";
}

export function linkRejected(): void {
	if (phase !== "linking") return;
	listed = true;
	uncertain = true;
	phase = "idle";
	outcome = "partial";
}

export function responseLost(): void {
	if (phase === "idle") return;
	uncertain = true;
	phase = "idle";
	outcome = "unknown";
}

export function oneItemPerKey(): boolean {
	return rows <= 1;
}

export function completeMeansLinked(): boolean {
	return outcome !== "complete" || (rows === 1 && linked);
}

export function failedMeansNothingCreated(): boolean {
	return outcome !== "failed" || rows === 0;
}

export function createdItemIsListed(): boolean {
	return (outcome !== "partial" && outcome !== "complete") || (rows === 1 && listed);
}
