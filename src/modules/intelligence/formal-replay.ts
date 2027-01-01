import { isRecord } from "../../shared/data.ts";

/** A counterexample replay names a test, never a command: each runner owns its executable, arguments and evidence. */
export type Replay =
	| { readonly runner: "bun"; readonly file: string }
	| { readonly runner: "cargo"; readonly manifest: string; readonly target: string; readonly test: string }
	| { readonly runner: "swift"; readonly package: string; readonly test: string }
	| { readonly runner: "apple"; readonly scheme: string; readonly project?: string; readonly workspace?: string; readonly targets?: readonly string[] }
	| { readonly runner: "pytest"; readonly file: string; readonly test: string }
	| { readonly runner: "go"; readonly module: string; readonly package: string; readonly test: string }
	| { readonly runner: "ctest"; readonly build: string; readonly test: string }
	| { readonly runner: "playwright"; readonly file: string; readonly test: string };

type Check = (value: unknown) => boolean;
const like = (pattern: RegExp): Check => (value) => typeof value === "string" && pattern.test(value);
const path = (suffix = /(?:)/): Check => (value) => typeof value === "string" && suffix.test(value)
	&& value.split("/").every((part) => /^[\w@.][\w@.-]*$/.test(part) && part !== ".." && part !== ".");
const directory: Check = (value) => value === "." || path()(value);
const optional = (check: Check): Check => (value) => value === undefined || check(value);
const families: Check = (value) => Array.isArray(value) && value.length > 0 && new Set(value).size === value.length
	&& value.every((family) => ["mac", "iphone", "ipad"].includes(family as string));

const shapes: Readonly<Record<Replay["runner"], Readonly<Record<string, Check>>>> = {
	bun: { file: path(/\.test\.[jt]sx?$/) },
	cargo: { manifest: path(/(?:^|\/)Cargo\.toml$/), target: like(/^\w[\w-]*$/), test: like(/^\w+(?:::\w+)*$/) },
	swift: { package: directory, test: like(/^\w+(?:\.\w+)?(?:\/\w+)*$/) },
	apple: { scheme: like(/^\w[\w .-]*$/), project: optional(path(/\.xcodeproj$/)), workspace: optional(path(/\.xcworkspace$/)), targets: optional(families) },
	pytest: { file: path(/\.py$/), test: like(/^\w+(?:::\w+)*$/) },
	go: { module: directory, package: directory, test: like(/^Test\w*$/) },
	ctest: { build: directory, test: like(/^\w[\w.:/-]*$/) },
	playwright: { file: path(/\.(?:spec|test)\.[cm]?[jt]sx?$/), test: like(/^[^\p{Cc}]{1,200}$/u) },
};

export function parseReplay(value: unknown, model: string): Replay {
	const replay: unknown = typeof value === "string" ? { runner: "bun", file: value } : value;
	if (isRecord(replay) && typeof replay.runner === "string" && Object.hasOwn(shapes, replay.runner)) {
		const shape = shapes[replay.runner as Replay["runner"]];
		if (Object.keys(replay).every((key) => key === "runner" || Object.hasOwn(shape, key))
			&& Object.entries(shape).every(([key, check]) => check(replay[key]))
			&& !(replay.runner === "apple" && replay.project && replay.workspace)) return replay as unknown as Replay;
	}
	throw new Error(`Invalid contract fields for ${model}: unsupported replay`);
}

/** Files that select this model again when they change. Directories are not tracked: list their files under sources. */
export function replayInputs(replay: Replay): string[] {
	if ("file" in replay) return [replay.file];
	return replay.runner === "cargo" ? [replay.manifest] : [];
}

/** Every project path a replay uses, for the project-local check before it runs. */
export function replayPaths(replay: Replay): string[] {
	switch (replay.runner) {
		case "cargo": return [replay.manifest];
		case "swift": return [replay.package];
		case "apple": return [replay.project ?? replay.workspace ?? "."];
		case "go": return [replay.module, replay.package === "." ? replay.module : `${replay.module}/${replay.package}`];
		case "ctest": return [replay.build];
		case "bun": case "pytest": case "playwright": return [replay.file];
	}
}

/** A session that started with the released loader imports this module later and still passes a plain test path. */
export function replayName(replay: Replay | string): string {
	if (typeof replay === "string") return replay;
	switch (replay.runner) {
		case "bun": return replay.file;
		case "cargo": return `cargo:${replay.manifest}#${replay.target}::${replay.test}`;
		case "swift": return `swift:${replay.package}#${replay.test}`;
		case "apple": return `apple:${replay.project ?? replay.workspace ?? "."}#${replay.scheme}`;
		case "go": return `go:${replay.module}/${replay.package}#${replay.test}`;
		case "ctest": return `ctest:${replay.build}#${replay.test}`;
		case "pytest": case "playwright": return `${replay.runner}:${replay.file}#${replay.test}`;
	}
}
