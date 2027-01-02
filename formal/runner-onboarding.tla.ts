type Caller = "wizard" | "agent";
let wizard = "idle";
let agent = "idle";
let published = false;
let wins = 0;

export function openSetup(who: Caller): void {
	if (published) return;
	if (who === "wizard" && wizard === "idle") wizard = "ready";
	if (who === "agent" && agent === "idle") agent = "ready";
}

export function skip(who: Caller): void {
	if (who === "wizard" && wizard === "ready") wizard = "skipped";
	if (who === "agent" && agent === "ready") agent = "skipped";
}

export function publishConfig(who: Caller): void {
	if (who === "wizard" && wizard !== "ready") return;
	if (who === "agent" && agent !== "ready") return;
	if (published) return;
	if (who === "wizard") wizard = "saved";
	else agent = "saved";
	published = true;
	wins = wins + 1;
}

export function firstRegistrationWins(): boolean {
	return wins <= 1;
}
