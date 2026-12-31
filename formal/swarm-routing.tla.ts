let prompt = "ordinary";
let guarded = false;
let escaped = false;
let stale = false;
let ready = false;
let sharedHidden = false;

export function expandSwarm(): void {
	prompt = "swarm";
	guarded = true;
}

export function promptPreview(): void {
	return;
}

export function ordinaryPrompt(): void {
	prompt = "ordinary";
	guarded = false;
	ready = false;
	sharedHidden = false;
}

export function cancelOrSettle(): void {
	prompt = "idle";
	guarded = false;
	ready = false;
	sharedHidden = false;
}

export function dispatch(allQuick: boolean, mixedChain: boolean): void {
	if (prompt === "idle") return;
	const allowed = !guarded || (allQuick && !mixedChain);
	if (prompt === "swarm" && (!allQuick || mixedChain) && allowed) escaped = true;
	if (prompt === "ordinary" && !allowed) stale = true;
	if (prompt === "swarm" && allowed) ready = true;
}

export function result(): void {
	ready = false;
	sharedHidden = false;
}

export function otherSessionKeepsItsModel(): boolean {
	return !ready || !sharedHidden;
}

export function onlyQuickInSwarm(): boolean {
	return !escaped;
}

export function noRestrictionAfterSwarm(): boolean {
	return !stale && (prompt !== "idle" || !guarded);
}
