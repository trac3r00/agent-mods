export let generation = 0;
export let live = 0;
let running1 = false;
let running2 = false;
let running3 = false;
export let shown = 0;
export let loading = false;
export let hidden = false;
let shownWhenHidden = 0;

export function select(): void {
	if (hidden || generation === 3) return;
	generation = generation + 1;
	live = generation;
	shown = 0;
	loading = true;
	if (generation === 1) running1 = true;
	if (generation === 2) running2 = true;
	if (generation === 3) running3 = true;
}

export function finishFirst(): void {
	if (!running1) return;
	running1 = false;
	if (live !== 1) return;
	shown = 1;
	loading = false;
	live = 0;
}

export function finishSecond(): void {
	if (!running2) return;
	running2 = false;
	if (live !== 2) return;
	shown = 2;
	loading = false;
	live = 0;
}

export function finishThird(): void {
	if (!running3) return;
	running3 = false;
	if (live !== 3) return;
	shown = 3;
	loading = false;
	live = 0;
}

export function disappear(): void {
	if (hidden) return;
	hidden = true;
	shownWhenHidden = shown;
	live = 0;
	loading = false;
}

export function latestLoadWins(): boolean {
	return shown === 0 || shown === generation;
}

export function spinnerFollowsLiveLoad(): boolean {
	return loading === (live !== 0);
}

export function hiddenViewIsFrozen(): boolean {
	return !hidden || shown === shownWhenHidden;
}
