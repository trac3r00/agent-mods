#!/usr/bin/env bun
import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { command, native, type Product, runLockstepProbe, run, Unsupported } from "../bop/lockstep.ts";

const ACTIONS = ["passwordAccepted", "secondFactorPasses", "fourMinutesPass", "noticeJobRuns", "noticeJobCannotMail", "mailIsTurnedOff"];
const NOTICES = ["incomplete_2fa_notifications_enabled", "send_incomplete_2fa_notifications", "process_incomplete_2fa_logins"];

function rustFunction(source: string, name: string): string {
	const found = new RegExp(`^(?:pub(?:\\([^)]*\\))? )?(?:const )?(?:async )?fn ${name}\\([\\s\\S]*?^\\}$`, "m").exec(source)?.[0];
	if (!found) throw new Error(`two_factor/mod.rs no longer has ${name}`);
	return found;
}

async function load(root: string, work: string): Promise<() => Promise<Product>> {
	const rustc = Bun.which("rustc") ?? [join(homedir(), ".cargo/bin/rustc"), "/opt/homebrew/bin/rustc"].find(existsSync);
	if (!rustc) throw new Unsupported("rustc is not installed");
	const twoFactor = await Bun.file(join(root, "src/api/core/two_factor/mod.rs")).text();
	const notices = join(work, "notices.rs");
	await Bun.write(notices, NOTICES.map(name => rustFunction(twoFactor, name)).join("\n\n"));
	const compile = (file: string, name: string, kind: string, ...more: string[]) => command([
		rustc, "--edition=2024", "-A", "warnings", "-C", "debug-assertions=on", "-L", work, "--out-dir", work,
		"--crate-name", name, "--crate-type", kind, ...more, join(import.meta.dir, file),
	], { VW_INCOMPLETE: join(root, "src/db/models/two_factor_incomplete.rs"), VW_NOTICES: notices });
	await compile("derives.rs", "derives", "proc-macro", "--extern", "proc_macro");
	await compile("chrono.rs", "chrono", "rlib");
	await compile("diesel.rs", "diesel", "rlib", "--extern", "derives", "--extern", "chrono");
	await compile("driver.rs", "driver", "bin", "--extern", "diesel", "--extern", "chrono");
	return () => native(join(work, "driver"), ACTIONS);
}

await runLockstepProbe({
	dir: import.meta.dir,
	load,
	holds: {
		repeatedLoginsNeverPostponeTheNotice: s => !s.postponed,
		onlyOverdueLoginsAreReported: s => !s.falseAlarm,
		eachLoginIsReportedAtMostOnce: s => Number(s.mails) <= Number(s.logins),
	},
	schedules: [
		["passwordAccepted", "noticeJobRuns", "fourMinutesPass", "passwordAccepted", "noticeJobRuns", "noticeJobRuns"],
		["passwordAccepted", "secondFactorPasses", "fourMinutesPass", "noticeJobRuns"],
		["passwordAccepted", "fourMinutesPass", "noticeJobCannotMail", "passwordAccepted", "noticeJobRuns"],
		["mailIsTurnedOff", "passwordAccepted", "fourMinutesPass", "fourMinutesPass", "passwordAccepted", "noticeJobRuns", "fourMinutesPass", "noticeJobRuns"],
		["passwordAccepted", "mailIsTurnedOff", "fourMinutesPass", "fourMinutesPass", "fourMinutesPass", "passwordAccepted"],
	],
	walks: 60,
	async evidence(create) {
		const { mails, failedMails } = await run(await create(), [
			"passwordAccepted", "fourMinutesPass", "passwordAccepted", "noticeJobCannotMail", "noticeJobRuns", "noticeJobRuns",
		]);
		return "real TwoFactorIncomplete and process_incomplete_2fa_logins on an in-memory table: repeated sign-ins never postpone the unfinished login notice. "
			+ `After ${failedMails} failed mail the same login was reported ${mails} time. SQL, the clock and the mail server are replaced`;
	},
});
