import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import test from "node:test";
import { fileURLToPath } from "node:url";

const credit = "Created with gpt-6.3-astra in OmO.";
const bot = "<!-- This is an auto-generated description by cubic. -->\n---\n## Summary by cubic\n";

for (const root of ["skills", "claude/skills"]) {
	const script = fileURLToPath(new URL(`../${root}/finish-pr/scripts/prepare-pr.mjs`, import.meta.url));
	const prepare = input => execFileSync(process.execPath, [script], { input, encoding: "utf8" });

	test(`${root}: remove a generated PR footer without rewriting the review bot section`, () => {
		const body = "## Verification\n\nFixed the reported bug.\n\n";
		assert.equal(prepare(body + credit + "\n\n" + bot), body + bot);
		assert.equal(prepare(`Fix\r\n\r\n${credit}\r\n`), "Fix\r\n");
		assert.equal(prepare("Fix\n\nCreated with Claude Sonnet 5.5 in OmO.\n"), "Fix\n");
		assert.equal(prepare("Fix\n\nCreated with grok-5 in OmO.\n"), "Fix\n");
	});

	test(`${root}: examples and contributor attribution are not generated PR footers`, () => {
		for (const body of [`> Example\n${credit}`, `Example:\n\`\`\`\n${credit}\n\`\`\`\n`, "Fix\n\nCreated with Claude Smith in OmO.\n"]) {
			assert.equal(prepare(body), body);
		}
	});
}
