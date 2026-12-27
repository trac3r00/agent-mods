import { join } from "node:path";
import { pathToFileURL } from "node:url";
import type { Seen } from "../church-transcribe/harness.ts";

const SHOW = "service";
type Handler = (data?: unknown) => void;
type Key = { face: { tone: string; value?: string }; command?: { type: string; index?: number } };
interface Connection {
	readonly link: { online: boolean };
	connect(endpoint: { port: number; token: undefined }): void;
	close(): void;
	send(command: object): Promise<boolean>;
}
interface Request { readonly path: string; readonly body?: string; answer(value: object): void }

/** The app's end of the events socket. It hands over messages only when the schedule says so. */
class Socket {
	static readonly OPEN = 1;
	static opened: Socket[] = [];
	readyState = 1;
	private readonly handlers = new Map<string, Handler>();
	constructor() { Socket.opened.push(this); }
	on(name: string, handler: Handler) { this.handlers.set(name, handler); }
	emit(name: string, data?: unknown) { this.handlers.get(name)?.(data); }
	ping() {}
	terminate() { this.readyState = 3; }
}

const settle = async () => { for (let turn = 0; turn < 12; turn++) await Promise.resolve(); };

/** The product's timers and requests, driven by hand so that a schedule takes no real time. */
function handDriven() {
	const timers = new Set<() => void>();
	const requests: Request[] = [];
	const real = { setTimeout, clearTimeout, setInterval, clearInterval, fetch, timeout: AbortSignal.timeout };
	const fakes = {
		setTimeout: (run: () => void) => { timers.add(run); return run; },
		clearTimeout: (run: () => void) => { timers.delete(run); },
		setInterval: () => 0,
		clearInterval: () => {},
		fetch: (url: string, { body, signal }: { body?: string; signal: AbortSignal }) => new Promise((resolve, reject) => {
			signal.addEventListener("abort", () => reject(new Error("aborted")));
			requests.push({ path: new URL(url).pathname, body, answer: value => resolve({ ok: true, status: 200, text: async () => JSON.stringify(value) }) });
		}),
	};
	return {
		requests,
		install() {
			Object.assign(globalThis, fakes);
			AbortSignal.timeout = () => new AbortController().signal;
		},
		restore() {
			const { timeout, ...rest } = real;
			Object.assign(globalThis, rest);
			AbortSignal.timeout = timeout;
		},
		retry() {
			const due = [...timers];
			timers.clear();
			for (const run of due) run();
		},
	};
}

interface Deck {
	Connection: new (change: () => void, log: () => void) => Connection;
	keyFor(kind: string, settings: object, link: object, t: (key: string) => string): Key;
}

/** Bundles the product's files unchanged, except that their `ws` package is the socket above. */
async function load(files: readonly string[], scratch: string): Promise<Deck> {
	const entry = join(scratch, "deck.ts");
	await Bun.write(entry, files.map(file => `export * from ${JSON.stringify(file)};\n`).join(""));
	Object.assign(globalThis, { DeckSocket: Socket });
	const { outputs } = await Bun.build({
		entrypoints: [entry], target: "node", outdir: join(scratch, "deck"),
		plugins: [{
			name: "hand-driven-ws",
			setup(build) {
				build.onResolve({ filter: /^ws$/ }, () => ({ path: "ws", namespace: "deck" }));
				build.onLoad({ filter: /^ws$/, namespace: "deck" }, () => ({ contents: "export const WebSocket = globalThis.DeckSocket;", loader: "js" }));
			},
		}],
	});
	return await import(pathToFileURL(outputs[0]?.path ?? "").href) as Deck;
}

export async function driveDeck(files: readonly string[], scratch: string, schedules: readonly (readonly string[])[]): Promise<Seen[]> {
	const { Connection, keyFor } = await load(files, scratch);

	const play = async (actions: readonly string[], hand: ReturnType<typeof handDriven>): Promise<Seen> => {
		Socket.opened = [];
		const app = { place: 0, onAir: false, slides: 2 };
		const connection = new Connection(() => {}, () => {});
		let line: Socket | undefined;
		let old: { socket: Socket; event: string } | undefined;
		let inFlight = false;
		let presses = 0;
		const broken = new Set<string>();
		const event = () => JSON.stringify({
			slide: app.place ? { presentation: SHOW, index: app.place - 1, visible: app.onAir } : null,
			announcement: null, media: null, mask: null, look: null, messages: [], props: [], players: {}, timers: {}, timer_secs: {}, controls_revision: app.slides,
		});
		const controls = () => ({
			revision: app.slides, presentations: [{ id: SHOW, title: "Service", slide_count: app.slides }],
			timers: [], macros: [], looks: [], messages: [], props: [], media: [],
		});
		const waiting = (path: string) => hand.requests.findIndex(request => request.path.endsWith(path));
		const key = (kind: string, settings = {}) => keyFor(kind, settings, connection.link, name => name);
		const goTo = (slide: number) => key("go-to", { presentation: SHOW, slide });
		const change = (next: Partial<typeof app>) => {
			Object.assign(app, next);
			if (line) inFlight = true;
		};
		for (const action of actions) {
			switch (action) {
				case "selectFirst": change({ place: 1, onAir: true }); break;
				case "selectSecond": change({ place: 2, onAir: true }); break;
				case "clearSlide": change({ onAir: false }); break;
				case "addSlide": if (app.slides === 2) change({ slides: 3 }); break;
				case "pressSecondKey": {
					const { command } = goTo(2);
					if (!command) break;
					const sent = connection.send(command);
					await settle();
					const [request] = hand.requests.splice(waiting("/command"), 1);
					const { type, index } = JSON.parse(request?.body ?? "{}") as { type?: string; index?: number };
					if (type !== "go_to" || index === undefined) throw new Error("the key sent another command");
					presses++;
					change({ place: index + 1, onAir: true });
					request?.answer({});
					if (!await sent) throw new Error("an accepted press was reported as lost");
					break;
				}
				case "lineOpens":
					if (line) break;
					if (Socket.opened.length) hand.retry();
					else connection.connect({ port: 1, token: undefined });
					line = Socket.opened.at(-1);
					if (line?.readyState !== Socket.OPEN) throw new Error("the plugin did not open the hand-driven socket");
					inFlight = true;
					break;
				case "eventArrives":
					if (!inFlight) break;
					inFlight = false;
					line?.emit("message", event());
					break;
				case "controlsArrive": {
					const index = waiting("/controls");
					if (index >= 0) hand.requests.splice(index, 1)[0]?.answer(controls());
					break;
				}
				case "lineDrops":
					if (!line) break;
					old = inFlight ? { socket: line, event: event() } : undefined;
					line.emit("close");
					line = undefined;
					inFlight = false;
					hand.requests.length = 0;
					break;
				case "oldLineSpeaks": old?.socket.emit("message", old.event); old = undefined; break;
				default: throw new Error(`unknown step ${action}`);
			}
			await settle();
			const online = goTo(1).face.tone !== "offline";
			const lit = [1, 2].filter(slide => goTo(slide).face.tone === "active");
			const expected = app.onAir ? [app.place] : [];
			if (online && !line) broken.add("deckIsOfflineWithoutLine");
			if (online && !inFlight && (lit.join() !== expected.join() || (key("clear-layer", { layer: "slide" }).face.tone === "active") !== app.onAir)) broken.add("settledDeckShowsWhatIsOnAir");
			if (online && !inFlight && waiting("/controls") < 0 && (goTo(3).face.tone === "warning") !== (app.slides === 2)) broken.add("settledDeckKnowsEverySlide");
			if (waiting("/command") >= 0) throw new Error(`a press was sent again after ${presses} presses`);
		}
		const online = goTo(1).face.tone !== "offline";
		const state = {
			place: app.place, onAir: app.onAir, slides: app.slides, deckOnline: online,
			deckPlace: online ? Number(key("next").face.value?.split("/")[0] ?? 0) : 0,
			deckOnAir: key("next").face.tone === "active",
			deckSlides: !online ? 0 : goTo(3).face.tone === "warning" ? 2 : 3,
		};
		connection.close();
		return { state: Object.entries(state).map(([name, value]) => `${name}=${value}`).join(","), broken: [...broken] };
	};

	const seen: Seen[] = [];
	for (const actions of schedules) {
		const hand = handDriven();
		hand.install();
		try {
			seen.push(await play(actions, hand));
		} finally {
			hand.restore();
		}
	}
	return seen;
}
