let owner = 0;
let phase = "unclaimed";
let childMayRun = false;
let reviewed = false;
let sandboxDeleted = false;
let releases = 0;
let revised = false;
let archived = false;
let replaced = false;

export function claim() {
	if (phase !== "unclaimed" || owner !== 0) return;
	owner = 1;
	phase = "transfer";
}

export function compete() {
	if (owner === 0) owner = 2;
}

export function neverStarted() {
	if (phase !== "transfer") return;
	owner = 0;
	phase = "cancelled";
}

export function attempt() {
	if (phase !== "transfer") return;
	phase = "uncertain";
	childMayRun = true;
}

export function confirmLaunch() {
	if (phase === "uncertain") phase = "live";
}

export function collect() {
	if (phase === "live" || phase === "changed") reviewed = true;
}

export function workerRevises() {
	if (phase !== "live" || !reviewed || revised) return;
	revised = true;
	reviewed = false;
	phase = "recollect";
}

export function replacePatch() {
	if (phase !== "recollect") return;
	archived = true;
	replaced = true;
	phase = "live";
}

export function priorPatchSurvives(): boolean {
	return !replaced || archived;
}

export function stopConfirmed() {
	if (phase !== "live" || !reviewed) return;
	phase = "ended";
	childMayRun = false;
}

export function finalWrite() {
	if (phase !== "ended") return;
	phase = "changed";
	reviewed = false;
}

export function clean() {
	if ((phase !== "ended" && phase !== "changed") || !reviewed) return;
	sandboxDeleted = true;
	phase = "deleted";
}

export function failedUnlink() {
	if (phase === "deleted") phase = "retry";
}

export function unlink() {
	if ((phase !== "deleted" && phase !== "retry") || owner !== 1) return;
	owner = 0;
	phase = "unlinked";
	releases = releases + 1;
}

export function persistRelease() {
	if (phase === "unlinked") phase = "released";
}

export function noReassignmentWhileRunning(): boolean {
	return !childMayRun || owner === 1;
}

export function noCleanupBeforeReview(): boolean {
	return !sandboxDeleted || (reviewed && !childMayRun);
}

export function releaseMeansUnlinkedOnce(): boolean {
	return releases <= 1 && (phase !== "released" || (owner !== 1 && releases === 1 && sandboxDeleted));
}
