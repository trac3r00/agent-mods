#!/usr/bin/env bun
import { join } from "node:path";
import { bundle, type Product, runLockstepProbe, run, flushProductTurn } from "../bop/lockstep.ts";

const TEAM = "11111111-1111-4111-8111-111111111111";
const SERVICE = "22222222-2222-4222-8222-222222222222";
type Reply = { data: unknown; error: { code: string; message: string } | null };
type CreateSetlist = (title: string, description?: string, teamId?: string, serviceId?: string) => Promise<{ success?: boolean; error?: string; data?: { id: string } }>;
interface Host {
	client: unknown;
	revalidate(path: string): void;
}
const host: Host = { client: undefined, revalidate: () => {} };
const refused = { code: "XX000", message: "synthetic" };

const boundary: Record<string, string> = {
	"@/lib/supabase/server": "export const createClient = async () => globalThis.__praise.client;",
	"@/app/console/admin-service": "export const logAdminAudit = async () => {};",
	"next/cache": "export const revalidatePath = path => globalThis.__praise.revalidate(path);",
	"nanoid": "export const nanoid = () => 'synthetic0';",
	"server-only": "",
};

async function load(root: string, work: string): Promise<() => Product> {
	Object.assign(globalThis, { __praise: host });
	const { createSetlist } = await bundle(join(root, "app/actions/create-setlist.ts"), work, boundary, {
		"@/lib/setlist-activity": join(root, "lib/setlist-activity.ts"),
	});
	return () => open(createSetlist as CreateSetlist);
}

function open(createSetlist: CreateSetlist): Product {
	const setlists: string[] = [];
	const shown = new Set<string>();
	let waiting: { kind: "insert" | "link"; commit: () => unknown; reply: (value: Reply) => void } | undefined;
	let attempts = 0, before = 0, links = 0, listed = 0, outcome = "none", failedAt = "none", lost = false, answer = "";

	const call = (kind: "insert" | "link", commit: () => unknown) =>
		new Promise<Reply>(reply => { waiting = { kind, commit, reply }; });
	const client = {
		auth: { getUser: async () => ({ data: { user: { id: "synthetic-user" } }, error: null }) },
		from: (table: string) => ({
			insert: (row: { title: string; team_id?: string }) => ({
				select: () => ({
					single: () => call("insert", () => {
						if (table !== "setlists" || row.team_id !== TEAM) throw new Error("the action wrote an unexpected row");
						const id = `setlist-${setlists.length + 1}`;
						setlists.push(id);
						return { id, title: row.title };
					}),
				}),
			}),
		}),
		rpc: (name: string, args: { p_service: string; p_setlist: string }) => call("link", () => {
			if (name !== "set_team_service_setlist" || args.p_service !== SERVICE || args.p_setlist !== setlists.at(-1)) {
				throw new Error("the action linked another setlist");
			}
			links++;
			return null;
		}),
	};
	const activate = () => {
		host.client = client;
		host.revalidate = path => {
			shown.add(path);
			if (path === "/setlists") listed = setlists.length;
		};
	};
	const reply = (kind: "insert" | "link", how: "commit" | "reject" | "lose") => async () => {
		if (waiting?.kind !== kind) return;
		activate();
		const { commit, reply } = waiting;
		waiting = undefined;
		const data = how === "reject" ? null : commit();
		if (how !== "commit") failedAt = kind;
		if (how === "lose") lost = true;
		reply(how === "commit" ? { data, error: null } : { data: null, error: refused });
		await flushProductTurn();
	};
	return {
		actions: {
			submit: async () => {
				if (outcome === "pending" || attempts === 3) return;
				activate();
				attempts++;
				before = setlists.length;
				lost = false;
				failedAt = "none";
				outcome = "pending";
				createSetlist("Synthetic", undefined, TEAM, SERVICE).then(result => {
					outcome = result.success && result.data?.id === setlists.at(-1) ? "created" : result.error ? "error" : "unreadable";
					answer = JSON.stringify(result);
				}, () => { outcome = "threw"; });
				await flushProductTurn();
			},
			insertCommits: reply("insert", "commit"),
			insertRejected: reply("insert", "reject"),
			insertResponseLost: reply("insert", "lose"),
			linkCommits: reply("link", "commit"),
			linkRejected: reply("link", "reject"),
		},
		state: () => ({ attempts, rows: setlists.length, before, links, listed, outcome, failedAt, lost }),
		close: () => answer,
	};
}

console.error = () => {};
await runLockstepProbe({
	dir: import.meta.dir,
	load,
	holds: {
		createdSetlistExistsAndIsListed: s => s.outcome !== "created" || (s.rows === Number(s.before) + 1 && s.listed === s.rows),
		failedLinkKeepsTheSetlist: s => s.failedAt !== "link" || s.outcome === "pending" || s.outcome === "created",
		answeredRejectionCreatesNothing: s => s.outcome !== "error" || s.lost === true || s.rows === s.before,
	},
	schedules: [
		["submit", "insertCommits", "linkCommits"],
		["submit", "insertCommits", "linkRejected"],
		["submit", "insertRejected", "submit", "insertCommits", "linkCommits"],
		["submit", "insertResponseLost", "submit", "insertCommits", "linkRejected"],
	],
	walks: 200,
	async evidence(create) {
		const answers: unknown[] = [];
		for (const last of ["linkCommits", "linkRejected"]) {
			const product = await create();
			await run(product, ["submit", "insertCommits", last]);
			answers.push(product.close?.());
		}
		const { rows } = await run(await create(), ["submit", "insertResponseLost", "submit", "insertCommits", "linkCommits"]);
		return "real createSetlist keeps the setlist when the service link fails. "
			+ `Known gaps: a failed link ${answers[0] === answers[1] ? "gives the caller the same answer as a complete save" : "is reported to the caller"}; `
			+ `a retry after a lost response ${rows === 2 ? "makes a second setlist" : "reuses the first setlist"}`;
	},
});
