#!/usr/bin/env bun
import { Database } from "bun:sqlite";
import { mkdtempSync } from "node:fs";
import { join } from "node:path";
import { bundle, type Product, runLockstepProbe, run, flushProductTurn } from "./lockstep.ts";

type Reply = ReturnType<typeof Promise.withResolvers<string>>;
const OCCURRENCE = { capability: "receipts", key: "synthetic-occurrence" } as const;
interface Records {
	occurrence(capability: string, key: string, mode: "live"): { state: string } | null | undefined;
}
interface Bop {
	emitCapability(deps: object, input: object): Promise<string>;
	releaseHeld(deps: object): Promise<string[]>;
	migrateCapabilityRecords(db: Database): void;
	CapabilityRecords: new (db: Database) => Records;
}

const boundary: Record<string, string> = {
	"./corrections": "export const features = text => text; export const similarity = () => 0;",
	"./delivery": "export const receiptMessageIds = receipt => [receipt];",
	"./log": "export const logger = { info() {}, warn() {} };",
	"./outbound-guard": "export const stripSentinels = text => text; export const withoutInternals = text => text;",
	"./receipt-budget": "export const receiptCapped = () => false; export const dropCappedReceipt = () => {}; export const spendReceipt = () => {};",
};

async function load(root: string, work: string): Promise<() => Product> {
	const entry = join(work, "entry.ts");
	const [effects, records] = ["src/capability-effects.ts", "src/capability-records.ts"].map(path => JSON.stringify(join(root, path)));
	await Bun.write(entry, `export { emitCapability, releaseHeld } from ${effects};\nexport { CapabilityRecords, migrateCapabilityRecords } from ${records};\n`);
	const bop = await bundle(entry, work, boundary) as unknown as Bop;
	return () => open(bop, join(mkdtempSync(join(work, "state-")), "state.sqlite"));
}

function open(bop: Bop, path: string): Product {
	let now = 1_800_000_000_000;
	let posted = 0, restarts = 0, failedPasses = 0, quiet = false, woke = false;
	let flight: { onWire: boolean; reply: Reply } | undefined;
	let failure: Error | undefined;
	const start = () => {
		const db = new Database(path);
		db.transaction(() => bop.migrateCapabilityRecords(db)).immediate();
		const records = new bop.CapabilityRecords(db);
		const deps = {
			config: { owner: {} },
			thread: "telegram:1000000001",
			now: () => now,
			gate: {
				decide: () => ({}),
				quietUntil: () => quiet ? now + 1000 : undefined,
				admit: () => ({ pass: { decision: "tell" } }),
			},
			store: {
				capabilityRecords: records,
				capabilities: { mode: () => "live", live: () => {}, shadow: () => {} },
				rules: { status: () => ({ stopped: false }) },
				corrections: { list: () => [] },
			},
			transport: () => {
				woke ||= quiet;
				flight = { onWire: false, reply: Promise.withResolvers<string>() };
				return flight.reply.promise;
			},
		};
		return { db, records, deps };
	};
	let service = start();
	const record = () => service.records.occurrence(OCCURRENCE.capability, OCCURRENCE.key, "live")?.state ?? "none";
	const watch = async (pass: Promise<unknown>) => {
		pass.catch((error: unknown) => { failure = new Error(`bop rejected a pass: ${String(error)}`); });
		await flushProductTurn();
		if (failure) throw failure;
	};
	const speak = (onDecided?: () => void) =>
		bop.emitCapability(service.deps, { ...OCCURRENCE, cls: "notice", text: "Synthetic", topic: "synthetic", reason: "synthetic", onDecided });
	const land = async (settleReply: (reply: Reply) => void) => {
		const landed = flight;
		flight = undefined;
		if (landed) settleReply(landed.reply);
		await flushProductTurn();
	};
	return {
		actions: {
			producerSpeaks: async () => {
				if (!flight) await watch(speak());
			},
			passDiesBeforeCommit: async () => {
				if (flight || failedPasses === 2 || record() !== "none") return;
				failedPasses++;
				const died = new Error("synthetic crash");
				const outcome = await speak(() => { throw died; }).catch((error: unknown) => error);
				if (outcome !== died) throw new Error("a pass that died was reported as decided");
			},
			quietHoursStart: () => { quiet = true; },
			quietHoursEnd: () => {
				if (quiet) now += 2000;
				quiet = false;
			},
			releasePass: async () => {
				if (!flight) await watch(bop.releaseHeld(service.deps));
			},
			messengerPosts: () => {
				if (!flight || flight.onWire) return;
				flight.onWire = true;
				posted++;
			},
			receiptArrives: async () => {
				if (flight?.onWire) await land(reply => reply.resolve("message-1"));
			},
			connectionBreaks: () => land(reply => reply.reject(new Error("synthetic disconnect"))),
			serviceRestarts: () => {
				if (restarts === 2) return;
				restarts++;
				flight = undefined;
				service.db.close();
				service = start();
			},
		},
		state: () => ({ record: record(), posted, restarts, failedPasses, quiet, woke }),
		close: () => service.db.close(),
	};
}

await runLockstepProbe({
	dir: import.meta.dir,
	load,
	holds: {
		saidAtMostOnce: s => Number(s.posted) <= 1,
		sentMeansPosted: s => s.record !== "sent" || s.posted === 1,
		quietHoursAreKept: s => !s.woke,
	},
	schedules: [
		["producerSpeaks", "messengerPosts", "receiptArrives", "producerSpeaks", "messengerPosts"],
		["producerSpeaks", "messengerPosts", "serviceRestarts", "producerSpeaks", "messengerPosts"],
		["producerSpeaks", "messengerPosts", "connectionBreaks", "serviceRestarts", "producerSpeaks", "messengerPosts"],
		["quietHoursStart", "producerSpeaks", "releasePass", "serviceRestarts", "quietHoursEnd", "releasePass", "messengerPosts", "receiptArrives", "releasePass"],
		["passDiesBeforeCommit", "producerSpeaks", "messengerPosts", "receiptArrives"],
	],
	walks: 60,
	async evidence(create) {
		const { record, posted } = await run(await create(), ["producerSpeaks", "serviceRestarts", "producerSpeaks", "messengerPosts"]);
		return "real emitCapability, releaseHeld and CapabilityRecords on temporary SQLite never repeat a message after a restart or a lost receipt. "
			+ `Known trade-off: a restart after admission and before the post leaves the record ${record} with ${posted} posts`;
	},
});
