let generation = 0;
let mounted = true;
let first = 0;
let second = 0;
let shown = 0;
let app = "open";
let work = "none";
let timedOut = false;

export function invoke(): void {
	if (!mounted || app !== "open" || generation === 3 || (first !== 0 && second !== 0)) return;
	generation = generation + 1;
	shown = 0;
	if (first === 0) first = generation;
	else second = generation;
}

export function firstReplies(): void {
	if (first === 0) return;
	const reply = first;
	first = 0;
	if (mounted && reply === generation) shown = reply;
}

export function secondReplies(): void {
	if (second === 0) return;
	const reply = second;
	second = 0;
	if (mounted && reply === generation) shown = reply;
}

export function closeWindow(): void {
	if (!mounted) return;
	mounted = false;
	shown = 0;
}

export function reopenWindow(): void {
	if (mounted || app !== "open" || generation === 3) return;
	mounted = true;
	generation = generation + 1;
}

export function requestStart(): void {
	if (app !== "open" || (work !== "none" && work !== "settled")) return;
	work = "opening";
}

export function startOpens(): void {
	if (work !== "opening" || app === "exited") return;
	work = app === "open" ? "running" : "none";
}

export function requestStop(): void {
	if (work === "running") work = "stopping";
}

export function workSettles(): void {
	if (work === "stopping" && app !== "exited") work = "settled";
}

export function requestExit(): void {
	if (app !== "open") return;
	app = "draining";
	if (work === "running") work = "stopping";
}

export function drainDeadline(): void {
	if (app === "draining" && work === "stopping") timedOut = true;
}

export function finishExit(): void {
	if (app !== "draining" || (work === "stopping" && !timedOut)) return;
	app = "exited";
}

export function onlyTheLatestReplyIsShown(): boolean {
	return shown === 0 || (mounted && shown === generation);
}

export function noWorkStartsAfterExitRequest(): boolean {
	return app === "open" || work !== "running";
}

export function exitWaitsOrReportsLoss(): boolean {
	return app !== "exited" || work !== "stopping" || timedOut;
}
