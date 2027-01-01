#!/usr/bin/env bun
import { join } from "node:path";
import { command, native, type Product, runLockstepProbe, run, Unsupported } from "../bop/lockstep.ts";

const ACTIONS = [
	"begin", "beginRefused", "uploadStalls", "release", "heardArrives", "textArrives", "doneArrives", "connectionDies", "pageIsRead", "poll", "cancel",
];

async function load(root: string, work: string): Promise<() => Promise<Product>> {
	const clang = Bun.which("clang");
	if (!clang) throw new Unsupported("clang is not installed");
	const esp = join(root, "esp32");
	const gateway = await Bun.file(join(esp, "components/omo/omo_chat_gateway.c")).text();
	await Bun.write(join(work, "gateway_under_test.c"), gateway.replace(/^#include.*$/gm, ""));
	const voice = await Bun.file(join(esp, "main/voice.c")).text();
	const sizes = voice.match(/^#define (?:CAPTURE|RELEASE|REPLY)_\w+ .*$/gm);
	const caller = /^static bool pressed_again\([\s\S]*?^static bool run_turn\([\s\S]*?^\}$/m.exec(voice)?.[0];
	if (!sizes || !caller) throw new Error("main/voice.c no longer has the turn caller between pressed_again and run_turn");
	await Bun.write(join(work, "caller_under_test.c"), `${sizes.join("\n")}\n${caller}\n`);
	const cjson = join(esp, "managed_components/espressif__cjson/cJSON");
	const binary = join(work, "gateway");
	await command([
		clang, "-std=gnu11", "-O0", "-w", "-fsanitize=undefined", "-fno-sanitize-recover=undefined",
		"-I", work, "-I", join(esp, "components/omo"), "-I", join(esp, "main"), "-I", cjson,
		join(import.meta.dir, "gateway_host.c"), join(import.meta.dir, "caller_host.c"),
		join(esp, "components/omo/omo_voice_proto.c"), join(cjson, "cJSON.c"), "-o", binary,
	]);
	return async () => {
		const product = await native(binary, [...ACTIONS, "refusedCaller"]);
		return {
			...product,
			state: () => {
				const { behind: _, ...observed } = product.state();
				return observed;
			},
			async close() {
				await product.close?.();
				return product.state().behind;
			},
		};
	};
}

await runLockstepProbe({
	dir: import.meta.dir,
	load,
	only: ACTIONS,
	holds: {
		acceptedTurnIsAlwaysAnswered: s => !s.lost,
		acceptedTurnHearsOnlyItself: s => !s.foreign,
	},
	schedules: [
		["begin", "release", "heardArrives", "textArrives", "doneArrives", "poll", "pageIsRead", "poll", "poll", "poll", "poll"],
		["begin", "release", "doneArrives", "poll", "poll"],
		["begin", "release", "heardArrives", "connectionDies", "poll", "poll", "poll"],
		["begin", "uploadStalls", "release", "poll", "begin", "release", "doneArrives", "poll", "poll"],
		["beginRefused", "release", "poll", "beginRefused", "release", "poll", "begin", "release", "doneArrives", "poll", "poll"],
	],
	walks: 40,
	async evidence(create) {
		const product = await create();
		const depths: unknown[] = [];
		for (let turn = 0; turn < 8; turn++) depths.push((await run(product, ["refusedCaller"])).depth);
		const behind = await product.close?.();
		return "real omo_chat_gateway.c on a host queue always answers an accepted turn, with its own events only. Not run on hardware. "
			+ `Known gap in the real run_turn of main/voice.c: queue depth after 1 to 8 refused turns in a row is ${depths.join(",")}, and the last one read an error from ${behind} turns earlier`;
	},
});
