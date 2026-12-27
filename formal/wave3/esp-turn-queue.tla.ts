let phase = "idle";
let stale = 0;
let queued = 0;
let terminal = "none";
let heard = "none";
let text = "none";
let end = "none";
let captionDue = false;
let peak = 0;

function send(last: boolean): void {
	if (stale + queued < 8) {
		queued = queued + 1;
		if (last) terminal = "queued";
	} else if (last) {
		terminal = "dropped";
	}
	if (stale + queued > peak) peak = stale + queued;
}

function newTurn(): void {
	terminal = "none";
	heard = "none";
	text = "none";
	end = "none";
	captionDue = false;
	peak = 0;
}

export function begin(): void {
	if (phase !== "idle") return;
	newTurn();
	stale = 0;
	queued = 0;
	phase = "recording";
}

export function beginRefused(): void {
	if (phase !== "idle") return;
	newTurn();
	stale = 0;
	queued = 0;
	send(true);
	phase = "refused";
}

export function uploadStalls(): void {
	if (phase !== "recording") return;
	send(true);
	phase = "refused";
}

export function lastUploadStalls(): void {
	if (phase !== "recording") return;
	send(true);
	phase = "failed";
}

export function release(): void {
	if (phase === "recording") {
		send(false);
		phase = "waiting";
	} else if (phase === "refused") {
		send(true);
		phase = "failed";
	}
}

export function heardArrives(): void {
	if (phase === "waiting" && end === "none" && heard === "none") heard = "ready";
}

export function textArrives(): void {
	if (phase === "waiting" && end === "none" && text === "none") text = "ready";
}

export function doneArrives(): void {
	if (phase === "waiting" && end === "none") end = "done";
}

export function connectionDies(): void {
	if (phase === "waiting" && end === "none") end = "dead";
}

export function captionTurns(): void {
	if (phase === "waiting" && end === "done" && text === "sent") captionDue = true;
}

export function poll(finalPage: boolean): void {
	if (phase !== "waiting" && phase !== "failed") return;
	if (phase === "waiting" && terminal === "none") {
		if (heard === "ready") {
			send(false);
			heard = "sent";
		}
		if (text === "ready") {
			send(false);
			text = "sent";
			captionDue = true;
		}
		if (end === "dead") {
			send(true);
		} else if (end === "done") {
			if (text === "sent" && captionDue) {
				send(false);
				captionDue = false;
			}
			if (text !== "sent" || finalPage) send(true);
		}
	}
	if (stale > 0) {
		stale = stale + queued - 1;
		queued = 0;
		phase = "idle";
	} else if (queued > 0) {
		queued = queued - 1;
		if (phase === "failed" || (terminal === "queued" && queued === 0)) {
			terminal = "delivered";
			stale = queued;
			queued = 0;
			phase = "idle";
		}
	}
}

export function cancel(): void {
	if (phase === "idle") return;
	stale = 0;
	queued = 0;
	terminal = "none";
	phase = "idle";
}

export function terminalIsNeverDropped(): boolean {
	return terminal !== "dropped";
}

export function noFormerTurnAnswersThisOne(): boolean {
	return phase === "idle" || stale === 0;
}

export function healthyPeakIsFive(): boolean {
	return peak <= 5;
}
