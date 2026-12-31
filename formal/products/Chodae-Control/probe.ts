#!/usr/bin/env bun
import { join } from "node:path";
import { type Product, runLockstepProbe, run, flushProductTurn, Unsupported } from "../bop/lockstep.ts";

const PAGE = "https://chodae.church/content-studio/messages/9/";
const MUTATIONS = "/content-studio/mutations";
type Listener = (event: PageEvent) => void;

class PageEvent {
	readonly target: unknown;
	readonly submitter = null;
	readonly key: string;
	prevented = false;
	stopped = false;
	constructor(target: unknown, key = "") {
		this.target = target;
		this.key = key;
	}
	preventDefault(): void { this.prevented = true; }
	stopImmediatePropagation(): void { this.stopped = true; }
}

class Listeners {
	private readonly byType = new Map<string, Listener[]>();
	addEventListener(type: string, listener: Listener): void {
		this.byType.set(type, [...this.byType.get(type) ?? [], listener]);
	}
	removeEventListener(type: string, listener: Listener): void {
		this.byType.set(type, (this.byType.get(type) ?? []).filter(known => known !== listener));
	}
	dispatch(type: string, event: PageEvent): PageEvent {
		for (const listener of this.byType.get(type) ?? []) {
			if (event.stopped) break;
			listener(event);
		}
		return event;
	}
}

class Element extends Listeners {
	readonly classList = { add: () => {}, remove: () => {} };
	readonly style = { setProperty: () => {} };
	readonly dataset = {};
	readonly isConnected = true;
	textContent = "";
	disabled = false;
	writes = 0;
	private html = "";
	private readonly found = new Map<string, Element>();
	get innerHTML(): string { return this.html; }
	set innerHTML(html: string) {
		this.html = html;
		this.writes++;
		this.found.clear();
	}
	querySelector(selector: string): Element | null {
		const action = /^\[data-act="(\w+)"\]$/.exec(selector)?.[1];
		if (action && !this.html.includes(`data-act="${action}"`)) return null;
		const known = this.found.get(selector) ?? new Element();
		if (action && !this.found.has(selector)) known.disabled = new RegExp(`data-act="${action}"[^>]*disabled`).test(this.html);
		this.found.set(selector, known);
		return known;
	}
	querySelectorAll(): Element[] { return []; }
	attachShadow(): Element { return this; }
	appendChild(): void {}
	focus(): void {}
	click(): void {
		if (!this.disabled) this.dispatch("click", new PageEvent(this));
	}
}

class Form extends Element {
	readonly elements = { namedItem: () => null };
	private readonly submitted: () => void;
	constructor(submitted: () => void) {
		super();
		this.submitted = submitted;
	}
	getAttribute(name: string): string | null { return { method: "post", action: MUTATIONS }[name] ?? null; }
	closest(): null { return null; }
	override querySelector(): null { return null; }
	requestSubmit(): void { this.submitted(); }
}
class FormValues {
	entries(): [string, string][] { return [["action", "update-message"], ["titleEnglish", "Synthetic"]]; }
}
class Absent {}
class Observer { observe(): void {} }

async function load(root: string): Promise<() => Promise<Product>> {
	const css = await Bun.file(join(root, "src/inject/inject.css")).text();
	const source = (await Bun.file(join(root, "src/inject/inject.js")).text())
		.replace('"__CHODAE_LOCAL_BASE__"', '"tauri://localhost/"').replace('"__CHODAE_CSS__"', () => JSON.stringify(css));
	return () => open(source);
}

async function open(source: string): Promise<Product> {
	let now = 1_800_000_000_000;
	let shownAt = 0, lastReview = -Infinity;
	let unexpected: Error | undefined;
	let requests = 0, sent = 0, reviewed = 0, unreviewed = 0, early = false, leaked = false;
	const timers = new Map<number, { at: number; every: number; run: () => void }>();
	const page = new Listeners();
	const created = new Map<string, Element>();
	const storage = { getItem: () => null, setItem: () => {}, removeItem: () => {} };
	const location = new URL(PAGE);
	const form: Form = new Form(() => {
		if (!page.dispatch("submit", new PageEvent(form)).prevented) sent++;
	});
	const window = Object.assign(page, {
		innerHeight: 900, innerWidth: 1280,
		__TAURI_INTERNALS__: { invoke: async (command: string) => command === "app_state" ? { lang: "en" } : null },
		fetch: async (_input: string, init?: { method?: string; body?: string }) => {
			if (init?.method === "POST") sent++;
			return new Response("");
		},
	});
	Object.assign(window, { window, top: window });
	const scope = {
		window, location, history: {}, navigator: { language: "en" }, localStorage: storage, sessionStorage: storage,
		document: Object.assign(new Listeners(), {
			readyState: "complete", cookie: "chodae_locale=en", forms: [form], head: new Element(), body: new Element(), documentElement: new Element(),
			createElement: (tag: string) => {
				const element = new Element();
				created.set(tag, element);
				return element;
			},
			querySelector: () => null,
		}),
		Date: { now: () => now },
		setInterval: (callback: () => void, every: number) => {
			const id = timers.size + 1;
			timers.set(id, { at: now + every, every, run: callback });
			return id;
		},
		clearInterval: (id: number) => {
			const timer = timers.get(id);
			if (timer) timer.at = Infinity;
		},
		requestAnimationFrame: () => 0, getComputedStyle: () => ({ position: "static" }),
		HTMLFormElement: Form, Element, HTMLSelectElement: Absent, RadioNodeList: Absent, HTMLCollection: Absent,
		FormData: FormValues, Request: Absent, MutationObserver: Observer,
	};
	new Function(...Object.keys(scope), source)(...Object.values(scope));
	await flushProductTurn();
	if (!("__chodae" in window)) throw new Unsupported("inject.js did not start on the synthetic page");
	const modal = created.get("chodae-studio-ui")?.querySelector(".modal-layer");
	if (!modal) throw new Unsupported("inject.js did not mount its dialog layer");

	const isOpen = () => modal.innerHTML !== "";
	const seconds = () => isOpen() ? Math.min(3, Math.floor((now - shownAt) / 1000)) : 0;
	const step = (action: () => void) => async () => {
		const before = sent;
		const writes = modal.writes;
		action();
		await flushProductTurn();
		if (unexpected) throw unexpected;
		if (modal.writes > writes && isOpen()) shownAt = now;
		return sent - before;
	};
	const press = (button: string) => step(() => modal.querySelector(`[data-act="${button}"]`)?.click());
	return {
		actions: {
			submitForm: async () => {
				if (requests === 3) return;
				requests++;
				if (await step(() => form.requestSubmit())()) leaked = true;
			},
			pageSaves: async () => {
				if (requests === 3) return;
				requests++;
				const went = await step(() => {
					window.fetch(MUTATIONS, { method: "POST", body: "action=publish&id=3" }).catch((error: unknown) => {
						if (!(error instanceof DOMException && error.name === "AbortError")) unexpected = new Error("the page save failed", { cause: error });
					});
				})();
				unreviewed += went;
				if (went && now - lastReview > 10_000) leaked = true;
			},
			secondPasses: async () => {
				for (let slice = 0; slice < 5; slice++) {
					now += 200;
					for (const timer of timers.values()) {
						if (timer.at > now) continue;
						timer.at += timer.every;
						timer.run();
					}
				}
				await flushProductTurn();
			},
			pressUpdate: async () => {
				const waited = now - shownAt;
				const went = await press("ok")();
				reviewed += went;
				if (!went) return;
				lastReview = now;
				if (waited < 3000) early = true;
			},
			pressCancel: press("cancel"),
			pressEscape: step(() => page.dispatch("keydown", new PageEvent(modal, "Escape"))),
		},
		state: () => ({ dialog: isOpen(), waited: seconds(), requests, sent, reviewed, unreviewed, early, leaked }),
	};
}

const wait = (seconds: number) => Array.from({ length: seconds }, () => "secondPasses");
await runLockstepProbe({
	dir: import.meta.dir,
	load,
	holds: {
		everySaveWasReviewedOrFollowsAReview: s =>
			!s.leaked && s.sent === Number(s.reviewed) + Number(s.unreviewed) && (s.unreviewed === 0 || Number(s.reviewed) > 0),
		reviewTakesThreeSeconds: s => !s.early,
	},
	schedules: [
		["submitForm", "pressUpdate", ...wait(2), "pressUpdate", "secondPasses", "pressUpdate"],
		["submitForm", ...wait(3), "pressCancel", "pressUpdate", "pageSaves", "pressEscape"],
		["pageSaves", ...wait(3), "pressUpdate", ...wait(11), "pageSaves", ...wait(2), "pressUpdate"],
		["submitForm", "pageSaves", ...wait(3), "pressUpdate", "pressEscape", "submitForm"],
	],
	walks: 200,
	async evidence(create) {
		const { unreviewed } = await run(await create(), ["submitForm", ...wait(3), "pressUpdate", ...wait(5), "pageSaves"]);
		return "real inject.js sends no form or page save before a three second review and sends nothing after Cancel or Escape. "
			+ `Known gap: a different page save within ten seconds of a review ${unreviewed === 1 ? "goes out without its own review" : "is reviewed too"}`;
	},
});
