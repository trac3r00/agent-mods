type Target = "directA" | "directB" | "relayA";
let current = "directA";
let pending = "none";
let cached = "none";
let queued = false;
let usedWrongTarget = false;

export function configure(target: Target): void {
	current = target;
}

export function startProbe(): void {
	if (pending === "none") pending = current;
}

export function finishProbe(): void {
	if (pending === "none") return;
	cached = pending;
	pending = "none";
}

function matches(): boolean {
	const sameHost = (cached === "directB") === (current === "directB");
	const sameRoute = (cached === "relayA") === (current === "relayA");
	return cached !== "none" && sameHost && sameRoute;
}

export function showAndQueue(): void {
	if (!matches()) return;
	if (cached !== current) usedWrongTarget = true;
	queued = true;
}

export function handleRequest(): void {
	if (!queued) return;
	queued = false;
	if (matches() && cached !== current) usedWrongTarget = true;
}

export function onlyCurrentTarget(): boolean {
	return !usedWrongTarget;
}
