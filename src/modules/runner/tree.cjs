const { execFileSync } = require("node:child_process");
const { createHash } = require("node:crypto");
const { closeSync, lstatSync, openSync, readlinkSync, readSync } = require("node:fs");

const git = (...args) => execFileSync("git", ["--no-optional-locks", "-c", "core.fsmonitor=false",
	...(process.platform === "win32" ? [] : ["-c", "core.fileMode=true"]), ...args], {
	encoding: "utf8", maxBuffer: 64 * 1024 * 1024, stdio: ["ignore", "pipe", "pipe"],
});
const paths = ["--", ".", ":(exclude).omo", ":(exclude).senpi", ":(exclude).agents", ":(exclude).mcp.json"];
const head = git("rev-parse", "--verify", "HEAD").trim();
if (git("ls-files", "-v", "-z", ...paths).split("\0").some(row => /^[a-zS] /.test(row))) {
	throw new TypeError("Tracked files hidden from Git cannot be verified");
}
const names = git("diff", "--no-ext-diff", "--no-textconv", "--name-only", "--no-renames", "-z", head, ...paths)
	+ git("ls-files", "--others", "--exclude-standard", "-z", ...paths);
const tree = createHash("sha256").update(head);
const buffer = Buffer.alloc(64 * 1024);
for (const path of [...new Set(names.split("\0").filter(Boolean))].sort()) {
	if (path.includes("\ufffd")) throw new TypeError("Invalid path encoding");
	const stat = lstatSync(path, { throwIfNoEntry: false });
	const content = createHash("sha256");
	const type = !stat ? "deleted" : stat.isSymbolicLink() ? "link" : stat.mode & 0o111 ? "executable" : "file";
	if (stat?.isSymbolicLink()) content.update(readlinkSync(path, "buffer"));
	else if (stat) {
		if (!stat.isFile()) throw new TypeError("Unsupported worktree entry");
		const fd = openSync(path, "r");
		try {
			let n;
			while ((n = readSync(fd, buffer)) > 0) content.update(buffer.subarray(0, n));
		} finally {
			closeSync(fd);
		}
	}
	tree.update(JSON.stringify([path, type, content.digest("hex")]));
}
console.log(tree.digest("hex"));
