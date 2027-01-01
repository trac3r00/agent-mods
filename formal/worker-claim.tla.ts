let owner = 0;
let requestingJob = 1;
let tokenMissing = false;
let phase = "unclaimed";
let childMayRun = false;
let recorded = false;
let reviewed = false;
let sandboxDeleted = false;
let releases = 0;
let remoteRevision = 1;
let savedRevision = 0;
let archivedRevision = 0;
let appliedRevision = 0;

export function claim() {
	if (phase !== "unclaimed" || owner !== 0) return;
	owner = 1;
	phase = "transfer";
}

export function compete() {
	if (owner === 0) owner = 2;
}

export function neverStarted() {
	if (phase !== "transfer" && phase !== "recorded") return;
	phase = "aborting";
}

export function cleanFailedLaunch() {
	if (phase !== "aborting") return;
	sandboxDeleted = true;
	owner = 0;
	phase = "cancelled";
}

export function recordLaunch() {
	if (phase !== "transfer") return;
	recorded = true;
	phase = "recorded";
}

export function attempt() {
	if (phase !== "recorded") return;
	phase = "uncertain";
	childMayRun = true;
}

export function liveChildHasRecoveryRecord(): boolean {
	return !childMayRun || recorded;
}

export function confirmLaunch() {
	if (phase === "uncertain") phase = "live";
}

export function collect() {
	if (phase !== "live" && phase !== "changed") return;
	if (savedRevision === 0) savedRevision = remoteRevision;
	if (savedRevision === remoteRevision) reviewed = true;
}

export function workerRevises() {
	if ((phase !== "live" && phase !== "stopFailed" && phase !== "stopping") || !reviewed || remoteRevision !== 1) return;
	remoteRevision = 2;
	reviewed = false;
	phase = "recollect";
}

export function archivePatch() {
	if (phase === "recollect") archivedRevision = savedRevision;
}

export function replacePatch() {
	if (phase !== "recollect" || archivedRevision !== savedRevision) return;
	savedRevision = remoteRevision;
	phase = childMayRun ? "live" : "changed";
}

export function priorPatchSurvives(): boolean {
	return savedRevision !== 2 || archivedRevision === 1;
}

export function stopFailed() {
	if (phase === "live" && reviewed) phase = "stopFailed";
}

export function stopFailureKeepsLiveClaim(): boolean {
	return phase !== "stopFailed" || (childMayRun && owner === 1 && appliedRevision === 0 && !sandboxDeleted && releases === 0);
}

export function stopConfirmed() {
	if ((phase !== "live" && phase !== "stopFailed") || !reviewed) return;
	phase = "stopping";
	childMayRun = false;
}

export function finalSnapshot() {
	if (phase === "stopping" && savedRevision === remoteRevision) phase = "ended";
}

export function apply() {
	if ((phase !== "ended" && phase !== "changed") || !reviewed || tokenMissing) return;
	appliedRevision = savedRevision;
}

export function onlyApplyFinalRevision(): boolean {
	return appliedRevision === 0 || (!childMayRun && appliedRevision === remoteRevision && phase !== "stopping");
}

export function loseTokenBeforeCleanup() {
	if (phase === "ended" || phase === "changed" || phase === "deleteFailed") tokenMissing = true;
}

export function deletionFailed() {
	if ((phase === "ended" || phase === "changed") && reviewed && !tokenMissing) phase = "deleteFailed";
}

export function deletionFailureKeepsClaimAndSandbox(): boolean {
	return phase !== "deleteFailed" || (owner === 1 && !childMayRun && !sandboxDeleted && releases === 0 && reviewed);
}

export function clean() {
	if ((phase !== "ended" && phase !== "changed" && phase !== "deleteFailed") || !reviewed || tokenMissing) return;
	sandboxDeleted = true;
	phase = "deleted";
}

export function tokenLossKeepsSandbox(): boolean {
	return !tokenMissing || !sandboxDeleted;
}

export function failedUnlink() {
	if (phase === "deleted") phase = "retry";
}

export function otherJobPresentsToken() {
	if (phase === "deleted" || phase === "retry") requestingJob = 2;
}

export function ownerRetries() {
	if (phase === "deleted" || phase === "retry") requestingJob = 1;
}

export function unlink() {
	if ((phase !== "deleted" && phase !== "retry") || owner !== requestingJob) return;
	owner = 0;
	phase = "unlinked";
	releases = releases + 1;
}

export function onlyOwnerReleases(): boolean {
	return releases === 0 || requestingJob === 1;
}

export function persistRelease() {
	if (phase === "unlinked") phase = "released";
}

export function noReassignmentWhileRunning(): boolean {
	return !childMayRun || owner === 1;
}

export function noCleanupBeforeReview(): boolean {
	return !sandboxDeleted || (phase === "cancelled" && !childMayRun) || (reviewed && !childMayRun);
}

export function failedLaunchKeepsClaimUntilClean(): boolean {
	return (phase !== "aborting" || owner === 1) && (phase !== "cancelled" || sandboxDeleted);
}

export function releaseMeansUnlinkedOnce(): boolean {
	return releases <= 1 && (releases === 0 || sandboxDeleted) && (phase !== "released" || (owner !== 1 && releases === 1 && sandboxDeleted));
}
