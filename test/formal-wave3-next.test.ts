import { contractTests, flush, type Fixture } from "../formal/wave3/harness.ts";

type Guard = "the idempotency key" | "the partial outcome" | "the memory of a lost response" | "revalidation after a partial success";
type Reply = { id: string } | { error: string };
type Result = { status: "failed" } | { status: "partial" | "complete"; id: string };

class Database {
	readonly items: { id: string; key: string }[] = [];
	readonly links = new Set<string>();
	waiting?: { kind: "insert" | "link"; commit: () => string; settle: ReturnType<typeof Promise.withResolvers<Reply>> };
	private readonly unique: boolean;
	constructor(unique: boolean) { this.unique = unique; }

	private call(kind: "insert" | "link", commit: () => string): Promise<Reply> {
		const settle = Promise.withResolvers<Reply>();
		this.waiting = { kind, commit, settle };
		return settle.promise;
	}
	insert(key: string) {
		return this.call("insert", () => {
			const existing = this.unique ? this.items.find(item => item.key === key) : undefined;
			const item = existing ?? { id: `item-${this.items.length + 1}`, key };
			if (!existing) this.items.push(item);
			return item.id;
		});
	}
	link(id: string) {
		return this.call("link", () => {
			this.links.add(id);
			return id;
		});
	}
	async answer(kind: "insert" | "link" | "any", how: "commit" | "reject" | "lose" | "commit and lose") {
		const call = this.waiting;
		if (!call || (kind !== "any" && call.kind !== kind)) return;
		this.waiting = undefined;
		const id = how.startsWith("commit") ? call.commit() : "";
		if (how.endsWith("lose")) call.settle.reject(new Error("connection lost"));
		else call.settle.resolve(how === "commit" ? { id } : { error: "synthetic" });
		await flush();
	}
}

function app(missing?: Guard): Fixture {
	const database = new Database(missing !== "the idempotency key");
	let listed: string[] = [];
	const revalidatePath = () => { listed = database.items.map(item => item.id); };

	async function createItem(key: string): Promise<Result> {
		const item = await database.insert(key);
		if ("error" in item) return { status: "failed" };
		const link = await database.link(item.id);
		if ("error" in link) {
			if (missing !== "revalidation after a partial success") revalidatePath();
			return { status: missing === "the partial outcome" ? "complete" : "partial", id: item.id };
		}
		revalidatePath();
		return { status: "complete", id: item.id };
	}

	let outcome = "none", attempts = 0, uncertain = false;
	async function submit(): Promise<void> {
		if (outcome === "pending" || outcome === "complete" || attempts === 3) return;
		attempts++;
		outcome = "pending";
		try {
			const result = await createItem("form-1");
			outcome = result.status === "failed" && uncertain && missing !== "the memory of a lost response" ? "unknown" : result.status;
			uncertain ||= result.status === "partial";
		} catch {
			outcome = "unknown";
			uncertain = true;
		}
	}

	return {
		actions: {
			submit: () => { void submit(); },
			insertCommits: () => database.answer("insert", "commit"),
			insertRejected: () => database.answer("insert", "reject"),
			linkCommits: () => database.answer("link", "commit"),
			linkCommitsUnseen: () => database.answer("link", "commit and lose"),
			linkRejected: () => database.answer("link", "reject"),
			responseLost: () => database.answer("any", "lose"),
		},
		state: () => ({ rows: database.items.length, linked: database.links.size > 0, listed: listed.length > 0, outcome, attempts }),
	};
}

contractTests<Guard>({
	model: "formal/wave3/next-partial-success.tla.ts",
	fixture: app,
	observe: ({ rows = 0, linked = false, listed = false, outcome = "", attempts = 0 }) => ({ rows, linked, listed, outcome, attempts }),
	weakenings: [
		{
			guard: "the idempotency key", from: "if (rows === 0) rows = rows + 1;", to: "rows = rows + 1;", breaks: "oneItemPerKey",
			schedule: ["submit", "insertCommits", "responseLost", "submit", "insertCommits"], harm: { rows: 2 },
		},
		{
			guard: "the partial outcome", from: 'outcome = "partial";', to: 'outcome = "complete";', breaks: "completeMeansLinked",
			schedule: ["submit", "insertCommits", "linkRejected"], harm: { outcome: "complete", linked: false },
		},
		{
			guard: "the memory of a lost response", from: 'uncertain ? "unknown" : "failed"', to: '"failed"', breaks: "failedMeansNothingCreated",
			schedule: ["submit", "insertCommits", "responseLost", "submit", "insertRejected"], harm: { outcome: "failed", rows: 1 },
		},
		{
			guard: "revalidation after a partial success", from: "\tlisted = true;\n\tuncertain = true;", to: "\tuncertain = true;", breaks: "createdItemIsListed",
			schedule: ["submit", "insertCommits", "linkRejected"], harm: { outcome: "partial", listed: false },
		},
	],
});
