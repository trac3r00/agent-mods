import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { checkerTest, checkText, contractTests, type Fixture } from "../formal/wave3/harness.ts";

type Guard = "queue room for a whole turn" | "the reset before a refused turn";
type Event = { type: "SENT" | "HEARD" | "REPLY" | "DONE" | "ERROR"; turn: number };

class EventQueue {
	private readonly events: Event[] = [];
	private readonly capacity: number;
	constructor(capacity: number) { this.capacity = capacity; }
	send(event: Event): boolean {
		if (this.events.length === this.capacity) return false;
		this.events.push(event);
		return true;
	}
	receive(): Event | undefined { return this.events.shift(); }
	reset(): void { this.events.length = 0; }
	get depth(): number { return this.events.length; }
	olderThan(turn: number): number { return this.events.filter(event => event.turn < turn).length; }
}

function voice(missing?: Guard): Fixture {
	const queue = new EventQueue(missing === "queue room for a whole turn" ? 4 : 8);
	const received = { heard: false, text: false, done: false, dead: false };
	const sent = { heard: false, reply: false, terminal: false };
	let turn = 0, caller = "idle", active = false, pageTurned = false, terminal = "none", peak = 0;

	const emit = (type: Event["type"]) => {
		const kept = queue.send({ type, turn });
		if (type === "DONE" || type === "ERROR") terminal = kept ? "queued" : "dropped";
		peak = Math.max(peak, queue.depth);
	};
	const fail = () => {
		active = false;
		emit("ERROR");
	};
	const newTurn = () => {
		turn++;
		peak = 0;
		terminal = "none";
		pageTurned = false;
		Object.assign(received, { heard: false, text: false, done: false, dead: false });
		Object.assign(sent, { heard: false, reply: false, terminal: false });
	};
	const pump = (finalPage: boolean) => {
		if (!active || sent.terminal) return;
		if (received.heard && !sent.heard) {
			emit("HEARD");
			sent.heard = true;
		}
		if (received.text && !sent.reply) {
			emit("REPLY");
			sent.reply = pageTurned = true;
		}
		if (received.dead) return fail();
		if (!received.done) return;
		if (sent.reply) {
			if (pageTurned) emit("REPLY");
			pageTurned = false;
			if (!finalPage) return;
		}
		sent.terminal = true;
		emit("DONE");
	};
	const network = (part: keyof typeof received) => () => {
		if (caller === "waiting" && active && !received.done && !received.dead) received[part] = true;
	};

	return {
		actions: {
			begin: () => {
				if (caller !== "idle") return;
				queue.reset();
				newTurn();
				caller = "recording";
			},
			beginRefused: () => {
				if (caller !== "idle") return;
				if (missing !== "the reset before a refused turn") queue.reset();
				newTurn();
				emit("ERROR");
				caller = "refused";
			},
			uploadStalls: () => {
				if (caller !== "recording") return;
				fail();
				caller = "refused";
			},
			lastUploadStalls: () => {
				if (caller !== "recording") return;
				fail();
				caller = "failed";
			},
			release: () => {
				if (caller === "recording") {
					active = true;
					emit("SENT");
					caller = "waiting";
				} else if (caller === "refused") {
					emit("ERROR");
					caller = "failed";
				}
			},
			heardArrives: network("heard"),
			textArrives: network("text"),
			doneArrives: network("done"),
			connectionDies: network("dead"),
			captionTurns: () => {
				if (active && received.done && sent.reply) pageTurned = true;
			},
			poll: finalPage => {
				if (caller !== "waiting" && caller !== "failed") return;
				pump(finalPage);
				const event = queue.receive();
				if (event?.type !== "DONE" && event?.type !== "ERROR") return;
				if (event.turn === turn) terminal = "delivered";
				active = false;
				caller = "idle";
			},
			cancel: () => {
				if (caller === "idle") return;
				queue.reset();
				active = false;
				terminal = "none";
				caller = "idle";
			},
		},
		state: () => ({ caller, depth: queue.depth, former: caller === "idle" ? 0 : queue.olderThan(turn), terminal, peak }),
	};
}

const model = "formal/wave3/esp-turn-queue.tla.ts";
const refusal = ["beginRefused", "release", "poll(FALSE)"];
const eighthRefusal = [...Array.from({ length: 7 }, () => refusal).flat(), "beginRefused", "release"];
const sourceOrder = {
	guard: "the reset before a refused turn", from: "\tstale = 0;\n\tqueued = 0;\n\tsend(true);", to: "\tsend(true);",
} as const;

contractTests<Guard>({
	model,
	fixture: voice,
	observe: ({ phase = "", stale = 0, queued = 0, terminal = "", peak = 0 }) =>
		({ caller: phase, depth: Number(stale) + Number(queued), former: phase === "idle" ? 0 : stale, terminal, peak }),
	weakenings: [
		{
			guard: "queue room for a whole turn", from: "stale + queued < 8", to: "stale + queued < 4", breaks: "terminalIsNeverDropped",
			schedule: ["begin", "release", "heardArrives", "textArrives", "doneArrives", "poll(TRUE)"], harm: { terminal: "dropped" },
		},
		{ ...sourceOrder, breaks: "noFormerTurnAnswersThisOne", schedule: [...refusal, "beginRefused"], harm: { former: 1 } },
		{ ...sourceOrder, breaks: "terminalIsNeverDropped", schedule: eighthRefusal, harm: { terminal: "dropped", depth: 8 } },
	],
});

test("seven refused turns in a row still fit in the source order; the eighth does not", async () => {
	const states = await Promise.all([7, 8].map(async turns => {
		const fixture = voice("the reset before a refused turn");
		for (const step of eighthRefusal.slice(0, turns * refusal.length - 1)) await fixture.actions[step.replace(/\(.*/, "")]?.(false);
		return fixture.state();
	}));
	expect(states).toMatchObject([{ depth: 8, terminal: "queued" }, { depth: 8, terminal: "dropped" }]);
});

checkerTest("five slots are enough for every turn when each one starts with a reset", async () => {
	const source = readFileSync(new URL(`../${model}`, import.meta.url), "utf8");
	const five = await checkText(source.replace("stale + queued < 8", "stale + queued < 5"));
	expect(five.status, five.detail).toBe("bounded");
});
