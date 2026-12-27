import { afterEach, expect, setDefaultTimeout, test } from "bun:test";
import { Database } from "bun:sqlite";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { drive, tracesFor } from "../formal/wave1/replay.ts";
import { checkModel, loadPlan, MANIFEST, type CheckResult } from "../src/modules/intelligence/formal.ts";
import { verify } from "../src/modules/intelligence/unified-tla.ts";
import { posixTest } from "./platform.ts";
import { useTempDir } from "./tmp.ts";

setDefaultTimeout(60_000);
const temp = useTempDir("formal-wave1-", { real: true });
/** The checker's own counterexamples first (with --replay), then the schedules its faulty models produced. */
const schedules = (model: string, ...known: string[][]) => [...tracesFor(model), ...known];

test("an unknown step, an empty schedule or a missing invariant fails the replay", async () => {
	const holds = { fine: () => true };
	await expect(drive(["start", "typo"], { start: () => {} }, holds)).rejects.toThrow("No driver action for step 2: typo");
	await expect(drive([], {}, holds)).rejects.toThrow("needs steps");
	await expect(drive(["start"], { start: () => {} }, {})).rejects.toThrow("invariants");
});

function requests(guarded: boolean) {
	const root = temp();
	mkdirSync(join(root, "formal"));
	writeFileSync(join(root, MANIFEST), JSON.stringify({ "a.tla.ts": ["a.ts"] }));
	const plan = loadPlan(root);
	const abort = new AbortController();
	const jobs: Array<{ finish: (value: CheckResult) => void; done: Promise<void> }> = [];
	const revoked = new Set<number>();
	const pending = new Set<number>();
	let current = 0;
	let held = 0;
	let stale = false;
	const settle = (id: number) => async () => {
		const job = jobs[id - 1];
		if (!job || !pending.delete(id)) return;
		job.finish({ status: "bounded", detail: "ok" });
		await job.done;
	};
	return {
		actions: {
			start: async () => {
				if (jobs.length === 2) return;
				if (current) revoked.add(current);
				const id = current = jobs.length + 1;
				const entered = Promise.withResolvers<void>();
				const result = Promise.withResolvers<CheckResult>();
				const done = verify(plan, {
					root, signal: guarded ? abort.signal : undefined, active: async () => !guarded || current === id,
					check: async () => {
						held++;
						entered.resolve();
						return result.promise.finally(() => held--);
					},
				}).then(report => { if (report && revoked.has(id)) stale = true; });
				jobs.push({ finish: result.resolve, done });
				pending.add(id);
				await entered.promise;
			},
			cancel: () => {
				if (current) revoked.add(current);
				current = 0;
				abort.abort();
			},
			settleFirst: settle(1),
			settleSecond: settle(2),
		},
		invariants: { revokedNeverPublishes: () => !stale, heldOncePerPending: () => held === pending.size },
	};
}

test("verify() never publishes a superseded or cancelled run and lets go of every check", async () => {
	for (const steps of schedules("formal/wave1/async-generation.tla.ts",
		["start", "start", "settleFirst", "settleSecond"], ["start", "start", "settleSecond", "settleFirst"], ["start", "cancel", "settleFirst"])) {
		const real = requests(true);
		await drive(steps, real.actions, real.invariants);
	}
	for (const steps of [["start", "start", "settleFirst"], ["start", "cancel", "settleFirst"]]) {
		const faulty = requests(false);
		await expect(drive(steps, faulty.actions, faulty.invariants)).rejects.toThrow("revokedNeverPublishes is violated after step 3");
	}
});

const hub = join(import.meta.dir, "../src/modules/sync/hub.py");
/** Runs the real hub, stopping it before and after its commit until the schedule decides what happens next. */
const steppedHub = `
import io, runpy, sqlite3, sys, types
commands = sys.stdin
sys.stdin = types.SimpleNamespace(buffer=io.BytesIO(commands.readline().encode()))
def pause(state):
    print(state, flush=True)
    commands.readline()
class Stepped(sqlite3.Connection):
    def __exit__(self, *error):
        pause("open")
        done = super().__exit__(*error)
        pause("committed")
        return done
connect = sqlite3.connect
sqlite3.connect = lambda *args, **options: connect(*args, factory=Stepped, **options)
runpy.run_path(sys.argv[1], run_name="__main__")
`;
const children = new Set<ReturnType<typeof spawn>>();
afterEach(() => {
	for (const child of children) child.kill("SIGKILL");
	children.clear();
});

function publisher(script: string) {
	const cwd = temp();
	const request = JSON.stringify({
		version: 1, project: "alpha", device: "a", revision: 0, writer: "machine-1",
		data: { version: 1, project: "alpha", device: "a", settings: {}, memory: ["once"], sessions: [], log: { sessions: 0, messagesInTails: 0 } },
	});
	let run: { child: ReturnType<typeof spawn>; next: () => Promise<string>; resume: () => void; closed: Promise<unknown> } | undefined;
	let committed = false;
	let acknowledged = false;
	const count = (table: string) => {
		const db = new Database(join(cwd, "hub.sqlite3"), { create: true });
		try {
			if (!db.query("SELECT 1 FROM sqlite_master WHERE name=?").get(table)) return 0;
			return (db.query(`SELECT count(*) AS n FROM ${table}`).get() as { n: number }).n;
		} finally {
			db.close();
		}
	};
	return {
		actions: {
			begin: async () => {
				if (run || acknowledged) return;
				const child = spawn("python3", ["-c", steppedHub, script], { cwd, stdio: ["pipe", "pipe", "inherit"] });
				children.add(child);
				const lines = createInterface({ input: child.stdout })[Symbol.asyncIterator]();
				run = {
					child, closed: once(child, "close"), resume: () => child.stdin.write("\n"),
					next: async () => String((await lines.next()).value),
				};
				child.stdin.write(`${request}\n`);
				committed = false;
				expect(await run.next()).toBe("open");
			},
			commit: async () => {
				if (!run || committed) return;
				run.resume();
				expect(await run.next()).toBe("committed");
				committed = true;
			},
			reply: async () => {
				if (!run || !committed) return;
				run.resume();
				expect(JSON.parse(await run.next())).toEqual({ version: 1, revision: 1, peers: [] });
				await run.closed;
				acknowledged = true;
				run = undefined;
			},
			crash: async () => {
				if (!run) return;
				run.child.kill("SIGKILL");
				await run.closed;
				run = undefined;
			},
		},
		invariants: {
			effectAtMostOnce: () => count("snapshots") <= 1,
			receiptMatchesEffect: () => count("publishers") === Math.min(count("snapshots"), 1),
			acknowledgedIsDurable: () => !acknowledged || count("snapshots") === 1,
		},
	};
}

posixTest("the sync hub applies one publication once across real crashes before and after its commit", async () => {
	for (const steps of schedules("formal/wave1/sqlite-recovery.tla.ts",
		["begin", "crash", "begin", "commit", "reply"], ["begin", "commit", "crash", "begin", "commit", "reply"])) {
		const real = publisher(hub);
		await drive(steps, real.actions, real.invariants);
	}
	const source = readFileSync(hub, "utf8");
	const faulty = source.replace("(not current or current[1] != payload)", "True").replace('request["revision"] != revision', "False");
	const script = join(temp(), "hub.py");
	writeFileSync(script, faulty);
	const { actions, invariants } = publisher(script);
	await expect(drive(["begin", "commit", "crash", "begin", "commit"], actions, invariants)).rejects.toThrow("effectAtMostOnce is violated after step 5");
});

const agentTla = process.env.OMO_AGENT_TLA_BIN ?? join(homedir(), "Developer/agent-tla/bin/agent-tla");

function lease(fault?: "former owner" | "after cancel") {
	const root = temp();
	const events: Array<Record<string, unknown>> = [];
	const add = (type: string, fields: Record<string, unknown> = {}) => events.push({ seq: events.length + 1, job: "job", type, ...fields });
	const held = (worker: number) => ({ owner: `w${worker}`, epoch: worker });
	add("create");
	add("assign", held(1));
	add("start", held(1));
	let owner = 1;
	let phase = "running";
	const complete = (worker: number) => () => {
		if (worker !== owner && fault !== "former owner") return;
		if (phase !== "running" && fault !== "after cancel") return;
		phase = "completed";
		add("complete", held(worker));
	};
	return {
		actions: {
			handoff: () => {
				if (phase !== "running" || owner !== 1) return;
				add("handoff", { ...held(1), nextOwner: "w2", nextEpoch: 2 });
				owner = 2;
				add("start", held(2));
			},
			cancel: () => {
				if (phase !== "running") return;
				phase = "cancelled";
				add("cancel");
			},
			completeFirst: complete(1),
			completeSecond: complete(2),
		},
		invariants: {
			agentTlaAccepts: async () => {
				writeFileSync(join(root, "job.agent.json"), JSON.stringify(events));
				const result = await checkModel("job.agent.json", { root });
				if (result.status === "inconclusive" && !/^Evidence/.test(result.detail)) throw new Error(result.detail);
				return result.status !== "violation";
			},
		},
	};
}

posixTest.skipIf(!existsSync(agentTla))("agent-tla accepts current-lease reports and rejects the two unsafe ones", async () => {
	for (const steps of schedules("formal/wave1/ownership.tla.ts",
		["handoff", "completeFirst", "completeSecond"], ["cancel", "completeFirst"], ["completeSecond", "completeFirst"])) {
		const real = lease();
		await drive(steps, real.actions, real.invariants);
	}
	for (const [fault, steps] of [["former owner", ["handoff", "completeFirst"]], ["after cancel", ["cancel", "completeFirst"]]] as const) {
		const faulty = lease(fault);
		await expect(drive(steps, faulty.actions, faulty.invariants)).rejects.toThrow("agentTlaAccepts is violated after step 2");
	}
});
