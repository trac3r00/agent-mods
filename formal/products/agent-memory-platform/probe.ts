#!/usr/bin/env bun
import { Database } from "bun:sqlite";
import { join } from "node:path";
import { bundle, type Product, runLockstepProbe, run } from "../bop/lockstep.ts";

type Worker = "first" | "second";
type Lease = { id: string; fence: number; leaseToken: string };
interface Store {
	claim(authenticate: () => object, body: object): Lease;
	heartbeat(authenticate: () => object, body: object): object;
	result(authenticate: () => object, body: object): object;
}
interface Platform {
	createAttemptStore(db: { connection: Database; now(): string }): Store;
	AttemptError: new (status: number) => Error;
	schemaSql: string;
	continuitySql: string;
	workSql: string;
}

const boundary: Record<string, string> = {
	"../server/authority-observed": `
		const sorted = value => value && typeof value === "object" && !Array.isArray(value)
			? Object.fromEntries(Object.keys(value).sort().map(key => [key, sorted(value[key])])) : value;
		export const intentFingerprint = input => new Bun.CryptoHasher("sha256").update(JSON.stringify(sorted(input))).digest("hex");`,
	"../server/authority-recipient": "export const agentPrincipal = principal => principal.actor;",
	"../shared/fields": "export const timestamp = { parse: value => value };",
	"./attempt-contract": `
		const same = { parse: value => value };
		export const attemptClaimInput = same, attemptLeaseInput = same, attemptResultInput = same, attemptView = same, attemptBinding = same;
		export const attemptPolicy = { parse: () => ({
			maxSteps: 20, maxActiveSeconds: 300, maxAttempts: 3, modelTokenAllowance: 0, leaseSeconds: 30, inputTokens: 0, outputTokens: 0,
		}) };
		export class AttemptError extends Error { constructor(status) { super("Request rejected"); this.status = status; } }
		export const tokenHash = value => new Bun.CryptoHasher("sha256").update(value).digest("hex");`,
	"./attempt-goal-context": "export const attemptGoalContext = (db, _principal, id) => db.connection.query('SELECT * FROM goals WHERE id=?').get(id);",
	"./profiles": "export const getSoulProfile = () => ({ version: 1 });",
	"./sessions": "export const createSessionStore = () => ({ validate() {} });",
};

async function load(root: string, work: string): Promise<() => Product> {
	const from = (file: string) => JSON.stringify(join(root, "src/storage", file));
	const entry = join(work, "entry.ts");
	await Bun.write(entry, [
		`export { createAttemptStore } from ${from("attempts.ts")};`,
		`export { schemaSql, continuitySql } from ${from("schema.ts")};`,
		`export { workSql } from ${from("work-schema.ts")};`,
		'export { AttemptError } from "./attempt-contract";',
	].join("\n"));
	const platform = await bundle(entry, work, boundary) as unknown as Platform;
	return () => open(platform);
}

const START = Date.parse("2026-10-09T12:00:00.000Z");
const HALF_LEASE = 16_000;
const goalId = "synthetic-goal", hostId = "synthetic-host", ownerId = "synthetic-owner", agentId = "synthetic-agent", session = "synthetic-session";

function open({ createAttemptStore, AttemptError, schemaSql, continuitySql, workSql }: Platform): Product {
	let now = START;
	const clock = () => new Date(now).toISOString();
	const connection = new Database(":memory:", { strict: true });
	connection.exec("PRAGMA foreign_keys = ON;");
	connection.exec(schemaSql);
	connection.exec(continuitySql);
	connection.exec(workSql);
	const grant = { agentIds: [agentId], scopes: ["owner"], projectIds: [], capabilities: ["read-memory"] };
	connection.query("INSERT INTO hosts(id,owner_id,label,grant_epoch,created_at) VALUES(?,?,'synthetic',1,?)").run(hostId, ownerId, clock());
	connection.query("INSERT INTO grants(host_id,agent_ids,scopes,project_ids,capabilities) VALUES(?,?,?,?,?)")
		.run(hostId, ...[grant.agentIds, grant.scopes, grant.projectIds, grant.capabilities].map(value => JSON.stringify(value)) as [string, string, string, string]);
	connection.query("INSERT INTO enrollment(id,host_id,grant_epoch,expires_at,consumed_at) VALUES('synthetic-enrollment',?,1,?,?)")
		.run(hostId, clock(), clock());
	connection.query(`INSERT INTO runtime_sessions(id,owner_id,host_id,agent_id,native_session_id,host_epoch,profile_revision,state,expires_at)
		VALUES(?,?,?,?,'synthetic-native',1,1,'current','2027-01-01T00:00:00.000Z')`).run(session, ownerId, hostId, agentId);
	connection.query(`INSERT INTO goals(id,owner_id,revision,status,accepted_revision,host_id,agent_id,created_at,updated_at)
		VALUES(?,?,1,'enabled',1,?,?,?,?)`).run(goalId, ownerId, hostId, agentId, clock(), clock());
	const store = createAttemptStore({ connection, now: clock });
	const authenticate = () => ({ actor: { ownerId, hostId, agentId, grantEpoch: 1, grant }, grant });

	const leases = new Map<Worker, Lease>();
	let intents = 0, waits = 0, staleAccepted = false, last: Worker | undefined, renewedAt = 0;
	const intent = () => ({ goalId, expectedRevision: 1, intentId: `intent-${++intents}` });
	const accepted = (request: () => unknown): boolean => {
		try {
			request();
			return true;
		} catch (error) {
			if (error instanceof AttemptError) return false;
			throw error;
		}
	};
	const claim = (worker: Worker) => () => {
		const running = now < renewedAt + 30_000;
		if (!accepted(() => leases.set(worker, store.claim(authenticate, {
			...intent(), sessionHandle: session, nativeSessionId: "synthetic-native", threadId: "synthetic-thread", runId: worker,
		})))) return;
		if (running && last) staleAccepted = true;
		last = worker;
		renewedAt = now;
	};
	const speak = (worker: Worker, operation: "heartbeat" | "result") => () => {
		const lease = leases.get(worker);
		if (!lease) return;
		const body = { ...intent(), attemptId: lease.id, fence: lease.fence, leaseToken: lease.leaseToken };
		const receipt = { type: "attempt-finished", outcome: "succeeded", evidenceDigest: null };
		if (!accepted(() => operation === "heartbeat" ? store.heartbeat(authenticate, body) : store.result(authenticate, { ...body, receipt }))) return;
		if (last !== worker || now >= renewedAt + 30_000) staleAccepted = true;
		renewedAt = now;
		if (operation === "result") last = undefined;
	};
	const count = (where: string) => connection.query<{ total: number }, []>(`SELECT count(*) AS total FROM attempts ${where}`).get()?.total ?? 0;
	return {
		actions: {
			firstClaims: claim("first"), secondClaims: claim("second"),
			firstHeartbeat: speak("first", "heartbeat"), secondHeartbeat: speak("second", "heartbeat"),
			firstFinishes: speak("first", "result"), secondFinishes: speak("second", "result"),
			halfLeasePasses: () => {
				if (waits === 6) return;
				waits++;
				now += HALF_LEASE;
			},
		},
		state: () => {
			const running = connection.query<{ id: string; lease_expires_at: string }, []>("SELECT id,lease_expires_at FROM attempts WHERE status='running'").all();
			if (running.length > 1) throw new Error("one goal has two running attempts");
			const [row] = running;
			const holder = row ? [...leases].find(([, lease]) => lease.id === row.id)?.[0] ?? "unknown" : "none";
			return {
				holder, lease: row ? Math.max(0, Math.ceil((Date.parse(row.lease_expires_at) - now) / HALF_LEASE)) : 0,
				attempts: count(""), finished: count("WHERE status='succeeded'"), waits, staleAccepted,
			};
		},
		close: () => connection.close(),
	};
}

await runLockstepProbe({
	dir: import.meta.dir,
	load,
	holds: {
		onlyTheLeaseHolderIsHeard: s => !s.staleAccepted,
		eachAttemptFinishesOnce: s => Number(s.finished) <= Number(s.attempts),
		aLiveLeaseHasOneHolder: s => s.lease === 0 || s.holder === "first" || s.holder === "second",
	},
	schedules: [
		["firstClaims", "secondClaims", "firstHeartbeat", "firstFinishes", "firstFinishes"],
		["firstClaims", "halfLeasePasses", "halfLeasePasses", "firstHeartbeat", "secondClaims", "firstHeartbeat", "firstFinishes", "secondFinishes"],
		["firstClaims", "halfLeasePasses", "firstHeartbeat", "halfLeasePasses", "secondClaims", "firstFinishes", "secondClaims", "secondHeartbeat", "secondFinishes"],
	],
	walks: 60,
	async evidence(create) {
		const { finished, holder } = await run(await create(), ["firstClaims", "halfLeasePasses", "halfLeasePasses", "secondClaims", "firstFinishes"]);
		return "real createAttemptStore and SQL schema in memory accept heartbeats and results only from the current lease. "
			+ `A worker that lost its lease finished ${finished} attempts while ${holder} held it. Input parsing, sign-in and goal evidence are replaced at the boundary`;
	},
});
