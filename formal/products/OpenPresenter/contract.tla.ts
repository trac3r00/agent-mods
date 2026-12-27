export let place = 0;
export let onAir = false;
export let slides = 2;
let line = false;
let inFlight = false;
let seenPlace = 0;
let seenOnAir = false;
let seenSlides = 0;
let known = 0;
let fetching = false;
let oldEvent = false;
export let deckOnline = false;
export let deckPlace = 0;
export let deckOnAir = false;
export let deckSlides = 0;

export function selectFirst(): void {
	place = 1;
	onAir = true;
	if (line) inFlight = true;
}

export function selectSecond(): void {
	place = 2;
	onAir = true;
	if (line) inFlight = true;
}

export function clearSlide(): void {
	onAir = false;
	if (line) inFlight = true;
}

export function addSlide(): void {
	if (slides === 3) return;
	slides = 3;
	if (line) inFlight = true;
}

export function pressSecondKey(): void {
	if (!deckOnline) return;
	place = 2;
	onAir = true;
	inFlight = true;
}

export function lineOpens(): void {
	if (line) return;
	line = true;
	inFlight = true;
}

export function eventArrives(): void {
	if (!inFlight) return;
	inFlight = false;
	seenPlace = place;
	seenOnAir = onAir;
	seenSlides = slides;
	if (known < seenSlides) fetching = true;
	if (known === 0) return;
	deckOnline = true;
	deckPlace = seenPlace;
	deckOnAir = seenOnAir;
	deckSlides = known;
}

export function controlsArrive(): void {
	if (!fetching) return;
	fetching = false;
	known = slides;
	deckOnline = true;
	deckPlace = seenPlace;
	deckOnAir = seenOnAir;
	deckSlides = known;
}

export function lineDrops(): void {
	if (!line) return;
	line = false;
	oldEvent = inFlight && known > 0;
	inFlight = false;
	seenPlace = 0;
	seenOnAir = false;
	seenSlides = 0;
	known = 0;
	fetching = false;
	deckOnline = false;
	deckPlace = 0;
	deckOnAir = false;
	deckSlides = 0;
}

export function oldLineSpeaks(): void {
	if (!oldEvent) return;
	oldEvent = false;
}

export function settledDeckShowsWhatIsOnAir(): boolean {
	return !deckOnline || inFlight || (deckPlace === place && deckOnAir === onAir);
}

export function deckIsOfflineWithoutLine(): boolean {
	return line || !deckOnline;
}

export function settledDeckKnowsEverySlide(): boolean {
	return !deckOnline || inFlight || fetching || deckSlides === slides;
}
