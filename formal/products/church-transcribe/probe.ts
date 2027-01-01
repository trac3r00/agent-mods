import { join } from "node:path";
import { faults } from "./faults.ts";
import { probeProduct } from "./harness.ts";

const observe = ["captured", "waiting", "sent", "delivered", "fileOpen", "onDisk", "firstOnDisk"];

await probeProduct(import.meta.dir, observe, faults, "the desktop Backlog kept unconfirmed sound in a playable WAV through lost connections", async (product, cases) => {
	const { scratch } = product;
	await Bun.write(join(scratch, "tracing.rs"), "#[macro_export] macro_rules! error { ($($t:tt)*) => { () } }\n#[macro_export] macro_rules! warn { ($($t:tt)*) => { () } }\n");
	await Bun.write(join(scratch, "ct_core.rs"), `#[path = ${JSON.stringify(product.source("crates/ct-core/src/live.rs"))}]\npub mod live;\n`);
	const rustc = (...args: string[]) => product.run(["rustc", "--edition", "2024", "--cap-lints", "allow", "-C", "opt-level=2", "--out-dir", scratch, "-L", scratch, ...args]);
	for (const name of ["tracing", "ct_core"]) await rustc("--crate-type", "rlib", "--crate-name", name, join(scratch, `${name}.rs`));
	const mount = (name: string, file: string) => `#[path = ${JSON.stringify(file)}]\nmod ${name};\n`;
	await Bun.write(join(scratch, "main.rs"), `${mount("backlog", product.source("crates/ct-desktop/src/backlog.rs"))}${mount("driver", product.driver("driver.rs"))}fn main() { driver::main() }\n`);
	await rustc("--crate-name", "driver", "--extern", "tracing", "--extern", "ct_core", join(scratch, "main.rs"));
	return product.driveSteps([join(scratch, "driver")], cases);
});
