let phase = "idle";
let resumes = 0;
let cancelled = false;
let fresh = false;

export function request(): void {
	phase = "working";
	resumes = 0;
	cancelled = false;
	fresh = false;
}

export function abort(): void {
	phase = "idle";
	cancelled = true;
}

export function settle(): void {
	phase = "idle";
}

export function unfinished(): void {
	if (phase === "working" && resumes === 0 || phase === "working" && resumes === 1 && fresh) {
		phase = "resuming";
		resumes = resumes + 1;
	}
}

export function workResult(): void {
	if (phase === "resuming") {
		phase = "working";
		fresh = true;
	}
}

export function secondResumeNeedsFreshWork(): boolean {
	return resumes <= 2 && (resumes < 2 || fresh) && (phase !== "resuming" || !cancelled);
}
