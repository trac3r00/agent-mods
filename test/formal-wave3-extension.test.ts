import { contractTests, type Fixture } from "../formal/wave3/harness.ts";

type Guard = "the no-resend rule for start" | "the check for the current port" | "the check for the current worker"
	| "settlement on disconnect" | "removal of settled requests";
type Command = { id: number; action: "start" | "stop" };
type Pending = Command & { resent: boolean; settle: (status: "done" | "failed" | "lost") => void };

class Port {
	onMessage: (reply: { id: number; error?: string }) => void = () => {};
	onDisconnect: () => void = () => {};
}

function extension(missing?: Guard): Fixture {
	let opened = 0;
	let openPort: Port | undefined, closedPort: Port | undefined;
	let toHost: Command | undefined, workerReply: { id: number } | undefined;
	let worker = 1, encoding = 0, starts = 0;

	const host = {
		activeWorker: 0,
		pending: new Set<number>(),
		receive({ id, action }: Command) {
			this.pending.add(id);
			workerReply = { id };
			if (action !== "start") return;
			starts++;
			encoding = worker;
			this.activeWorker = worker;
		},
		finished(from: number) {
			if (from !== worker && missing !== "the check for the current worker") return;
			this.activeWorker = 0;
		},
		workerStopped() {
			this.activeWorker = 0;
			for (const id of this.pending) openPort?.onMessage({ id, error: "worker stopped" });
			this.pending.clear();
		},
	};

	let nextId = 1, request = "none", settled = 0;
	const client = {
		port: undefined as Port | undefined,
		pending: new Map<number, Pending>(),
		waiting: undefined as Pending | undefined,
		connect() {
			if (this.port || opened === 3) return;
			opened++;
			const port = new Port();
			openPort = this.port = port;
			port.onMessage = reply => {
				const entry = this.pending.get(reply.id);
				if (missing !== "removal of settled requests") this.pending.delete(reply.id);
				entry?.settle(reply.error ? "failed" : "done");
			};
			port.onDisconnect = () => {
				if (this.port !== port && missing !== "the check for the current port") return;
				this.port = undefined;
				if (missing === "settlement on disconnect") return;
				for (const entry of this.pending.values()) {
					if (!entry.resent && (entry.action === "stop" || missing === "the no-resend rule for start")) {
						this.waiting = entry;
						request = "waiting";
					} else entry.settle("lost");
				}
				this.pending.clear();
			};
			const again = this.waiting;
			this.waiting = undefined;
			if (again) this.post({ ...again, id: nextId++, resent: true });
		},
		post(entry: Pending) {
			request = "pending";
			this.pending.set(entry.id, entry);
			toHost = { id: entry.id, action: entry.action };
		},
		send(action: Command["action"]) {
			if (!this.port || request === "pending" || (action === "start" && host.activeWorker)) return;
			settled = starts = 0;
			this.post({ id: nextId++, action, resent: false, settle: status => { request = status; settled++; } });
		},
	};

	let finishedFrom = 0;
	return {
		actions: {
			connect: () => client.connect(),
			sendStart: () => client.send("start"),
			sendStop: () => client.send("stop"),
			hostReceives: () => {
				const message = toHost;
				toHost = undefined;
				if (message) host.receive(message);
			},
			replyArrives: () => {
				const reply = workerReply;
				workerReply = undefined;
				if (!reply) return;
				host.pending.delete(reply.id);
				openPort?.onMessage(reply);
			},
			disconnect: () => {
				const port = openPort;
				openPort = toHost = workerReply = undefined;
				host.pending.clear();
				port?.onDisconnect();
			},
			closeIdleDocument: () => {
				if (!openPort || closedPort || host.activeWorker || request === "pending") return;
				closedPort = openPort;
				openPort = client.port = workerReply = undefined;
			},
			lateDisconnectArrives: () => {
				const port = closedPort;
				closedPort = undefined;
				port?.onDisconnect();
			},
			encoderFinishes: () => {
				if (!encoding || finishedFrom) return;
				finishedFrom = encoding;
				encoding = 0;
			},
			finishedArrives: () => {
				const from = finishedFrom;
				finishedFrom = 0;
				if (from) host.finished(from);
			},
			workerCrashes: () => {
				if (worker === 3) return;
				worker++;
				encoding = 0;
				host.workerStopped();
			},
		},
		state: () => ({ port: opened, open: !!openPort, live: !!client.port, request, starts, settled, worker, encoding, active: host.activeWorker }),
	};
}

contractTests<Guard>({
	model: "formal/wave3/extension-port.tla.ts",
	fixture: extension,
	observe: ({ port = 0, open = false, live = false, request = "", starts = 0, settled = 0, worker = 0, encoding = 0, active = 0 }) =>
		({ port, open, live, request, starts, settled, worker, encoding, active }),
	weakenings: [
		{
			guard: "the no-resend rule for start", from: 'request === "pending" && kind === "stop" && !resent', to: 'request === "pending" && !resent',
			breaks: "startRunsAtMostOnce", harm: { starts: 2 },
			schedule: ["connect", "sendStart", "hostReceives", "disconnect", "connect", "hostReceives"],
		},
		{
			guard: "the check for the current port", from: "if (current) live = false;", to: "live = false;",
			breaks: "believesTheRealPort", harm: { open: true, live: false },
			schedule: ["connect", "closeIdleDocument", "connect", "lateDisconnectArrives"],
		},
		{
			guard: "the check for the current worker", from: "if (current) active = 0;", to: "active = 0;",
			breaks: "activeRecordingIsNotForgotten", harm: { encoding: 2, active: 0 },
			schedule: ["connect", "sendStart", "hostReceives", "encoderFinishes", "workerCrashes", "sendStart", "hostReceives", "finishedArrives"],
		},
		{
			guard: "settlement on disconnect", from: '\t\trequest = "lost";\n\t\tsettled = settled + 1;\n', to: "",
			breaks: "noRequestWaitsOnADeadPort", harm: { open: false, request: "pending" },
			schedule: ["connect", "sendStart", "disconnect"],
		},
		{
			guard: "removal of settled requests", from: '\tif (request !== "pending") return;\n\trequest = "done";', to: '\trequest = "done";',
			breaks: "settlesAtMostOnce", harm: { settled: 2 },
			schedule: ["connect", "sendStop", "hostReceives", "workerCrashes", "replyArrives"],
		},
	],
});
