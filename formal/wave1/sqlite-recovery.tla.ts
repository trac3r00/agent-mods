let open = false;
let stagedEffect = 0;
let stagedReceipt = false;
let effects = 0;
let receipt = false;
let committed = false;
let acknowledged = false;
let crashes = 0;

export function begin(): void {
	if (open || acknowledged) return;
	open = true;
	committed = false;
	stagedEffect = 0;
	stagedReceipt = false;
	if (!receipt) {
		stagedEffect = 1;
		stagedReceipt = true;
	}
}

export function commit(): void {
	if (!open || committed) return;
	effects = effects + stagedEffect;
	receipt = receipt || stagedReceipt;
	committed = true;
}

export function reply(): void {
	if (!open || !committed) return;
	acknowledged = true;
	open = false;
}

export function crash(): void {
	if (!open || crashes === 2) return;
	crashes = crashes + 1;
	open = false;
}

export function effectAtMostOnce(): boolean {
	return effects <= 1;
}

export function receiptMatchesEffect(): boolean {
	return receipt === (effects > 0);
}

export function acknowledgedIsDurable(): boolean {
	return !acknowledged || (effects > 0 && receipt);
}
