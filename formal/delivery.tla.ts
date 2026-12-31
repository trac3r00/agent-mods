let collected = false;
let workerOK = false;
let tree = 0;
let checking = false;
let started = -1;
let verified = -1;
let accepted = -1;
let acceptedWrongTree = false;

export function collect(success: boolean): void {
	if (collected) return;
	collected = true;
	workerOK = success;
}

export function beginVerification(): void {
	if (!workerOK || checking || tree !== 0) return;
	checking = true;
	started = tree;
	verified = -1;
	accepted = -1;
}

export function edit(): void {
	if (tree === 2) return;
	tree = tree + 1;
}

export function finishVerification(passed: boolean): void {
	if (!checking) return;
	checking = false;
	if (passed && tree === started) verified = tree;
}

export function leadAccept(): void {
	if (checking || verified < 0 || verified !== tree) return;
	accepted = verified;
	if (accepted !== tree) acceptedWrongTree = true;
}

export function onlyCheckedTreeAccepted(): boolean {
	return !acceptedWrongTree && (accepted < 0 || (workerOK && accepted === verified));
}

export function noProofDuringRecheck(): boolean {
	return !checking || (verified < 0 && accepted < 0);
}
