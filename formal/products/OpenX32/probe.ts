import { join } from "node:path";
import { probeProduct } from "../church-transcribe/harness.ts";
import { faults } from "./faults.ts";

const observe = ["mixer", "shown", "question", "missed"];
const modules = ["confirm", "model", "params", "osc", "routing", "routing_opts", "console_params", "setup_params"];

await probeProduct(import.meta.dir, observe, faults, "the console's Confirm left the mute button showing the mixer's real value after lost, stale and crossing messages", async (product, cases) => {
	const { scratch } = product;
	const mount = (name: string, file: string) => `#[path = ${JSON.stringify(file)}]\nmod ${name};\n`;
	await Bun.write(join(scratch, "main.rs"), [
		"extern crate self as serde;\nextern crate self as serde_json;\npub use boundary::{Map, Value, to_value};\npub use no_derive::Serialize;\n",
		...["boundary", "driver"].map(name => mount(name, product.driver(`${name}.rs`))),
		...modules.map(name => mount(name, product.source(`src/${name}.rs`))),
		"fn main() { driver::main() }\n",
	].join(""));
	const rustc = (...args: string[]) => product.run(["rustc", "--edition", "2024", "--cap-lints", "allow", "-C", "debuginfo=0", "--out-dir", scratch, "-L", scratch, ...args]);
	await rustc("--crate-type", "proc-macro", "--crate-name", "no_derive", product.driver("no_derive.rs"));
	await rustc("--crate-name", "driver", "--extern", "no_derive", join(scratch, "main.rs"));
	return product.drive([join(scratch, "driver")], cases);
});
