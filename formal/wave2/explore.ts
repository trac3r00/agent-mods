import { readFileSync } from "node:fs";
import { join } from "node:path";

/** Observable state sent to the native replays, and one deliberately weakened guard per known mistake. */
export const contracts = {
	request: {
		observe: ["submitted", "owner", "sent1", "sent2", "resumes1", "resumes2", "claim1", "claim2"],
		engines: ["rust", "swift"],
		faults: {
			"dispatch-after-cancel": { from: "\tif (owner !== 1) return;\n\tsent1", to: "\tsent1", breaks: "noEffectClaimIsTrue" },
			"reply-without-generation": { from: "const mine = owner === 1;", to: "const mine = owner !== 0;", breaks: "replyBelongsToRequest" },
			"cancel-keeps-continuation": { from: "\t\tclaim2 = sent2 ? \"unknown\" : \"none\";\n\t}\n\towner = 0;", to: "\t\tclaim2 = sent2 ? \"unknown\" : \"none\";\n\t}", breaks: "resumedAtMostOnce" },
		},
	},
	view: {
		observe: ["generation", "live", "shown", "loading", "hidden"],
		engines: ["swift"],
		faults: {
			"compare-id-only": { from: "if (live !== 1) return;", to: "if (live !== 1 && live !== 3) return;", breaks: "latestLoadWins" },
			"disappear-keeps-load": { from: "\tshownWhenHidden = shown;\n\tlive = 0;\n\tloading = false;", to: "\tshownWhenHidden = shown;", breaks: "hiddenViewIsFrozen" },
		},
	},
	stream: {
		observe: ["captured", "kept", "connected", "sent", "saved", "copies", "acked", "stopping", "done"],
		engines: ["rust"],
		faults: {
			"finish-before-ack": { from: "\tif (acked !== captured && kept !== captured) return;\n", to: "", breaks: "finishLosesNothing" },
			"resend-without-dedupe": { from: "\tif (arrived <= saved) return;\n", to: "", breaks: "savedExactlyOnceInOrder" },
			"reconnect-without-rewind": { from: "\tsent = acked;\n\tarrived = acked;", to: "\tarrived = sent;", breaks: "savedExactlyOnceInOrder" },
		},
	},
	ipc: {
		observe: ["line", "attempts", "effects", "settled", "result"],
		engines: ["rust"],
		faults: {
			"retry-without-dedupe": { from: "\tnewFrame = false;\n\tif (!recorded) effects", to: "\tnewFrame = false;\n\teffects", breaks: "effectAtMostOnce" },
			"duplicate-reply-settles": { from: "\treplies = replies - 1;\n\tif (settled !== 0) return;", to: "\treplies = replies - 1;", breaks: "settledAtMostOnce" },
			"cancel-claims-no-effect": { from: "attempts === 0 ? \"none\" : \"unknown\"", to: "\"none\"", breaks: "resultIsHonest" },
		},
	},
} as const satisfies Record<string, {
	observe: readonly string[]; engines: readonly ("rust" | "swift")[];
	faults: Record<string, { from: string; to: string; breaks: string }>;
}>;

export type Name = keyof typeof contracts;
export const names = Object.keys(contracts) as Name[];
export type State = Record<string, string | number | boolean>;
export interface Case { model: Name; fault: string | null; actions: string[]; expect: State }

/** The model text. A weakened copy keeps only the property that its guard protects, so the trace is about that guard. */
export function source(name: Name, fault?: string): string {
	const text = readFileSync(join(import.meta.dir, `${name}.tla.ts`), "utf8");
	if (!fault) return text;
	const change = (contracts[name].faults as Record<string, { from: string; to: string; breaks: string }>)[fault];
	if (!change || text.split(change.from).length !== 2) throw new Error(`${name}/${fault} must weaken exactly one guard`);
	return text.replace(change.from, () => change.to)
		.replace(/^export function (\w+)\(\): boolean \{\n[\s\S]*?^\}\n/gm, (whole, property) => property === change.breaks ? whole : "");
}

/** The model's own functions over state that can be saved and restored. The model text stays the only definition. */
export function load(text: string) {
	const pick = (pattern: RegExp) => [...text.matchAll(pattern)].map(match => match[1] ?? "");
	const vars = pick(/^(?:export )?let (\w+)/gm);
	const actions = pick(/^export function (\w+)\(\): void/gm);
	const invariants = pick(/^export function (\w+)\(\): boolean/gm);
	const code = new Bun.Transpiler({ loader: "ts" }).transformSync(text).replace(/^export \{[^}]*\};?$/gm, "").replace(/^export /gm, "");
	const machine = new Function(`${code}
return { call: { ${[...actions, ...invariants].join(", ")} }, get: () => ({ ${vars.join(", ")} }), set: s => { ({ ${vars.join(", ")} } = s); } };`)() as {
		call: Record<string, () => unknown>; get(): State; set(state: State): void;
	};
	return { ...machine, actions, invariants, broken: () => invariants.filter(name => machine.call[name]?.() !== true) };
}

/** Breadth-first search. Every state and action pair ends one shortest path, refused actions included. */
export function explore(text: string, limit = 20_000) {
	const machine = load(text);
	const start = machine.get();
	const seen = new Map<string, { state: State; path: string[] }>([[JSON.stringify(start), { state: start, path: [] }]]);
	const edges: { actions: string[]; state: State }[] = [];
	for (const { state, path } of seen.values()) {
		machine.set(state);
		const broken = machine.broken();
		if (broken.length) return { distinct: seen.size, edges, violation: { broken, actions: path, state } };
		for (const action of machine.actions) {
			machine.set(state);
			machine.call[action]?.();
			const next = machine.get();
			const actions = [...path, action];
			edges.push({ actions, state: next });
			const key = JSON.stringify(next);
			if (!seen.has(key)) seen.set(key, { state: next, path: actions });
		}
		if (seen.size > limit) throw new Error(`more than ${limit} states`);
	}
	return { distinct: seen.size, edges, violation: undefined };
}

export function observed(name: Name, state: State): State {
	return Object.fromEntries(contracts[name].observe.map(key => [key, state[key] ?? "missing"]));
}

/** Final state after the same actions on the model, or on one weakened guard. */
export function replayModelActions(name: Name, actions: readonly string[], fault?: string) {
	const machine = load(source(name, fault));
	for (const action of actions) {
		const step = machine.call[action];
		if (!step || !machine.actions.includes(action)) throw new Error(`${name} has no action ${action}`);
		step();
	}
	return { state: machine.get(), broken: machine.broken() };
}

/** The shortest path through each weakened guard, with its broken result and the result of the intact guard. */
export function counterexamples(): Case[] {
	return names.flatMap(model => Object.keys(contracts[model].faults).flatMap(fault => {
		const { violation } = explore(source(model, fault));
		if (!violation) throw new Error(`${model}/${fault} was not caught`);
		const { actions } = violation;
		return [
			{ model, fault, actions, expect: observed(model, violation.state) },
			{ model, fault: null, actions, expect: observed(model, replayModelActions(model, actions).state) },
		];
	}));
}

/** One tab-separated row per case, so native tests need no JSON parser. */
export function rows(cases: readonly Case[]): string {
	return cases.map(({ model, fault, actions, expect }) =>
		`${[model, fault ?? "-", actions.join(","), Object.entries(expect).map(([key, value]) => `${key}=${value}`).join(",")].join("\t")}\n`).join("");
}

export function transitions(): Case[] {
	return names.flatMap(model => explore(source(model)).edges.map(({ actions, state }) => ({
		model, fault: null, actions, expect: observed(model, state),
	})));
}
