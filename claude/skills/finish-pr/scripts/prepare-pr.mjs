import { readFileSync } from "node:fs";

function authorEnd(body) {
	let fence = "";
	let quoted = false;
	let lastQuoted = false;
	for (const { 1: line, index } of body.matchAll(/^(.*)(?:\r?\n|$)/gmu)) {
		const marker = /^ {0,3}(`{3,}|~{3,})/u.exec(line)?.[1];
		if (fence) {
			if (marker?.startsWith(fence) && line.trim() === marker) fence = "";
		} else if (marker) {
			fence = marker;
		} else if (line === "<!-- This is an auto-generated description by cubic. -->") {
			return lastQuoted ? 0 : index;
		} else if (!line.trim()) {
			quoted = false;
		} else if (/^ {0,3}>/u.test(line)) {
			quoted = true;
		}
		if (line.trim()) lastQuoted = quoted;
	}
	return fence || lastQuoted ? 0 : body.length;
}

const body = readFileSync(0, "utf8");
const author = body.slice(0, authorEnd(body));
const footer = /\r?\n(?:\r?\n)?Created with (?:(?:gpt|claude|gemini|grok)(?:-[\w.:+-]+| (?=[\w.:+ -]*\d)[\w.:+ -]+) in )?(?:OmO|Claude Code)\.[ \t]*((?:\r?\n)*)$/iu.exec(author);
if (footer && author.slice(0, footer.index).trim()) {
	const ending = author === body ? body.match(/\r?\n$/u)?.[0] ?? "" : footer[1];
	process.stdout.write(author.slice(0, footer.index) + ending + body.slice(author.length));
} else {
	process.stdout.write(body);
}
