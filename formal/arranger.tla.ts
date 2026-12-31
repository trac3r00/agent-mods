type Terminal = "first" | "second" | "third";
let reply = { first: "pending", second: "pending", third: "waiting" };
let applied = 0;
let stopped = false;

export function finishLabelRead(id: Terminal, result: "ok" | "failed"): void {
	if (reply[id] !== "pending") return;
	reply[id] = result;
}

export function consumeInOrder(): void {
	if (stopped || reply.first === "pending" || reply.second === "pending") return;
	if (applied === 0) {
		if (reply.first === "failed") stopped = true;
		else applied = 1;
	} else if (applied === 1) {
		if (reply.second === "failed") stopped = true;
		else {
			applied = 2;
			reply = { first: reply.first, second: reply.second, third: "pending" };
		}
	} else if (applied === 2 && reply.third !== "pending") {
		if (reply.third === "failed") stopped = true;
		else applied = 3;
	}
}

export function onlySuccessfulPrefixApplied(): boolean {
	return (applied < 1 || reply.first === "ok") && (applied < 2 || reply.second === "ok") && (applied < 3 || reply.third === "ok");
}

export function laterBatchRequiresSuccess(): boolean {
	return reply.third === "waiting" || (applied >= 2 && reply.first === "ok" && reply.second === "ok");
}

export function failureLeavesNoOutstandingReads(): boolean {
	return !stopped || (reply.first !== "pending" && reply.second !== "pending" && reply.third !== "pending");
}
