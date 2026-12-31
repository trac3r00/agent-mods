import { expect, test } from "bun:test";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { productDir, runProbe, weakened } from "../formal/products/bop/faults.ts";
import { native } from "../formal/products/bop/lockstep.ts";
import { checkerTest, checkText, weaken } from "../formal/wave3/harness.ts";
import { posixTest } from "./platform.ts";
import { useTempDir } from "./tmp.ts";

const homes = {
	"praise-rm": "Developer", "Chodae-Control": "Developer", bop: "Developer",
	"bop-gadget-sdk": "src", "agent-memory-platform": "src", vw: "src",
} as const;
const products = Object.entries(homes).map(([id, home]) => ({ id, root: join(homedir(), home, id) }));
const temp = useTempDir("products-wave3-");

function setlistApp(onLinkFailure: string): string {
	const root = temp();
	mkdirSync(join(root, "app/actions"), { recursive: true });
	mkdirSync(join(root, "lib"));
	writeFileSync(join(root, "lib/setlist-activity.ts"), 'import "server-only";\nexport const logSetlistActivity = async () => {};\n');
	writeFileSync(join(root, "app/actions/create-setlist.ts"), `
		import { createClient } from "@/lib/supabase/server";
		import { logSetlistActivity } from "@/lib/setlist-activity";
		import { revalidatePath } from "next/cache";
		export async function createSetlist(title: string, _: undefined, team: string, service: string) {
			const supabase = await createClient();
			const { data, error } = await supabase.from("setlists").insert({ title, team_id: team }).select().single();
			if (error) return { error: error.message };
			await logSetlistActivity();
			const linked = await supabase.rpc("set_team_service_setlist", { p_service: service, p_setlist: data.id });
			if (linked.error) { ${onLinkFailure} }
			revalidatePath("/setlists");
			return { success: true, data };
		}`);
	return root;
}
const partial = ["submit", "insertCommits", "linkRejected"];

test("a probe passes a correct product and replays a reported schedule on it", async () => {
	const result = await runProbe("praise-rm", [setlistApp("")], [partial]);
	expect(result).toMatchObject({ code: 0, status: "passed" });
	expect(result.evidence).toStartWith("1 counterexamples replayed");
});

test("a probe names the broken property and its schedule, from its own schedules and from a reported one", async () => {
	const root = setlistApp('return { error: "link failed" };');
	const broken = { code: 1, status: "failed", checks: 0, evidence: `failedLinkKeepsTheSetlist is violated after ${partial.join(" -> ")}` };
	expect(await runProbe("praise-rm", [root])).toEqual(broken);
	expect(await runProbe("praise-rm", [root], [partial])).toEqual(broken);
});

test("a product that keeps the properties but leaves the model fails", async () => {
	const result = await runProbe("praise-rm", [setlistApp('await supabase.rpc("set_team_service_setlist", { p_service: service, p_setlist: data.id });')]);
	expect(result).toMatchObject({
		code: 1, status: "failed", evidence: "the product has listed=0, the model listed=1 after submit -> insertCommits -> linkRejected",
	});
});

test("an unknown or empty reported schedule is a failure, not a skip", async () => {
	const root = setlistApp("");
	expect(await runProbe("praise-rm", [root], [["submit", "bogus"]])).toMatchObject({ code: 1, evidence: "Unknown step: bogus" });
	expect(await runProbe("praise-rm", [root], [[]])).toMatchObject({ code: 1, status: "failed" });
});

interface Script { readonly answer?: string; readonly ending: string }
function switchDriver(root: string, { answer = "", ending }: Script): string {
	const file = join(root, "driver");
	writeFileSync(file, `#!/bin/sh
echo started >> "${root}/started"
on=false
code=0
while read -r step; do
	case $step in
		reset) on=false ;;
		flip) if [ $on = true ]; then on=false; else on=true; fi ;;
		spoil) code=7 ;;
	esac
	${answer}
	echo "{\\"on\\":$on}"
done
echo ended >> "${root}/ended"
${ending}
`, { mode: 0o700 });
	return file;
}

async function switchProbe(script: Script, { holds = "true", evidence = "" } = {}) {
	const root = temp();
	const driver = switchDriver(root, script);
	const lockstep = JSON.stringify(join(productDir("bop"), "lockstep.ts"));
	writeFileSync(join(root, "contract.json"), JSON.stringify({ sources: ["driver"], model: "switch" }));
	writeFileSync(join(root, "contract.tla.ts"), "export let on = false;\nexport function flip(): void { on = !on; }\n");
	writeFileSync(join(root, "probe.ts"), `
		import { native, run, runLockstepProbe } from ${lockstep};
		await runLockstepProbe({
			dir: import.meta.dir, only: ["flip"], schedules: [["flip"]], walks: 1,
			load: async () => () => native(${JSON.stringify(driver)}, ["flip", "spoil"]),
			holds: { calm: state => ${holds} },
			async evidence(open) { ${evidence} return "synthetic"; },
		});`);
	const child = Bun.spawn([process.execPath, "--no-install", join(root, "probe.ts"), root], {
		stdin: "ignore", stdout: "pipe", stderr: "ignore", timeout: 4000, killSignal: "SIGKILL", env: { ...process.env, UNIFIED_TLA_TRACES: "[]" },
	});
	const output = await new Response(child.stdout).text();
	const lines = (name: string) => existsSync(join(root, name)) ? readFileSync(join(root, name), "utf8").split("\n").length - 1 : 0;
	return { code: await child.exited, result: JSON.parse(output || "{}") as { status?: string; evidence?: string }, started: lines("started"), ended: lines("ended") };
}

posixTest("a native product passes only when it also ends well", async () => {
	expect(await switchProbe({ ending: "exit 0" })).toMatchObject({ code: 0, result: { status: "passed" } });
	const broken = await switchProbe({ ending: "echo 'late sanitizer report' >&2; exit 7" });
	expect(broken).toMatchObject({ code: 1, result: { status: "failed" } });
	expect(broken.result.evidence).toContain("ended with 7");
	expect(broken.result.evidence).toContain("late sanitizer report");
});

posixTest.each([
	{ name: "a signal", ending: "kill -SEGV $$", said: "ended with SIGSEGV" },
	{ name: "an answer nobody asked for", ending: "echo '{\"on\":true}'", said: "unexpected output" },
	{ name: "no end at all", ending: "exec sleep 30", said: "ended with SIGKILL" },
])("closing a native product reports $name", async ({ ending, said }) => {
	const product = await native(switchDriver(temp(), { ending }), ["flip"], 300);
	await product.actions.flip?.();
	expect(product.state()).toEqual({ on: true });
	await expect((async () => product.close?.())()).rejects.toThrow(said);
});

posixTest("a native product that fills stderr still answers", async () => {
	const noisy = await switchProbe({ answer: "head -c 200000 /dev/zero | tr '\\0' x >&2", ending: "exit 0" });
	expect(noisy).toMatchObject({ code: 0, result: { status: "passed" } });
});

posixTest("one product that ends badly does not leave the others open", async () => {
	const { code, result, started, ended } = await switchProbe({ ending: "exit $code" }, {
		evidence: 'const first = await open(); await open(); await run(first, ["spoil"]);',
	});
	expect(result.evidence).toContain("ended with 7");
	expect(code).toBe(1);
	expect(started).toBeGreaterThan(3);
	expect(ended).toBe(started);
});

posixTest("a broken property is reported before the bad end that follows it", async () => {
	const { code, result } = await switchProbe({ ending: "exit 7" }, { holds: "!state.on" });
	expect({ code, evidence: result.evidence }).toEqual({ code: 1, evidence: "calm is violated after flip" });
});

posixTest("a native product that dies during a step names the step and how it ended", async () => {
	const { result } = await switchProbe({ answer: "[ $step = flip ] && exit 9", ending: "exit 0" });
	expect(result.evidence).toContain("stopped at flip");
	expect(result.evidence).toContain("ended with 9");
});

test.each(products)("$id never passes without its product", async ({ id }) => {
	expect(await runProbe(id, [])).toMatchObject({ code: 2, status: "unsupported" });
	expect(await runProbe(id, [temp()])).toMatchObject({ code: 2, status: "unsupported", evidence: expect.stringContaining("missing product source") });
});

checkerTest.each([
	{ id: "praise-rm", from: '\tfailedAt = "link";\n\toutcome = "created";', to: '\tfailedAt = "link";\n\toutcome = "error";', breaks: "failedLinkKeepsTheSetlist" },
	{ id: "Chodae-Control", from: "if (!dialog || waited < 3) return;", to: "if (!dialog) return;", breaks: "reviewTakesThreeSeconds" },
	{ id: "bop", from: 'if (!sending && record === "quiet" && !quiet) admit();', to: 'if (!sending && record === "quiet") admit();', breaks: "quietHoursAreKept" },
	{ id: "bop-gadget-sdk", from: "\taccepted = true;\n\tdepth = 0;\n\tformer = 0;", to: "\taccepted = true;\n\tformer = depth;", breaks: "acceptedTurnHearsOnlyItself" },
	{ id: "agent-memory-platform", from: "if (attempts === 3 || lease > 0) return;", to: "if (attempts === 3) return;", breaks: "onlyTheLeaseHolderIsHeard" },
	{ id: "vw", from: "\tpending = true;\n", to: "\tpending = true;\n\tage = 0;\n", breaks: "repeatedLoginsNeverPostponeTheNotice" },
])("TLA-ts finds the weakened guard in the $id model", async ({ id, ...change }) => {
	const result = await checkText(weaken(readFileSync(join(productDir(id), "contract.tla.ts"), "utf8"), change));
	expect(result.status, result.detail).toBe("violation");
	expect(result.detail).toContain(change.breaks);
});

const onThisHost = products.filter(({ root }) => process.env.WAVE3_PRODUCTS === "1" && existsSync(root));
test.each(onThisHost)("every weakened guard of the real $id is caught", async ({ id, root }) => {
	expect((await weakened(id, root)).filter(row => !row.caught)).toEqual([]);
}, 60_000);
