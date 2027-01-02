import { join } from "node:path";
import { ControlRoom, taskRequest, type RoomAction } from "../src/modules/activity/control-room.ts";
import { collectActivity, type TaskActivity } from "../src/modules/activity/collect.ts";
import { SessionLocator } from "../src/modules/activity/detail.ts";
import { renderActivity } from "../src/modules/activity/render.ts";
import { buildDashboard, quotaLines } from "../src/modules/usage/view.ts";
import type { UsageStore } from "../src/modules/usage/store.ts";
import { Herdr } from "../src/shared/herdr.ts";
import { errorLines, Screen } from "../src/shared/screen.ts";

export async function watch(
	render: (width: number, frame: number) => Promise<string[]> | string[],
	shouldExit: () => boolean | Promise<boolean> = () => false,
	onKey: (key: string) => "quit" | undefined = (key) => (key === "q" || key === "\u0003" ? "quit" : undefined),
	mouse: boolean | "hover" | (() => boolean | "hover") = false,
	delay: () => number = () => 250,
): Promise<void> {
	const modesFor = (want: boolean | "hover"): string[] => (want === "hover" ? ["1000", "1003", "1006"] : want ? ["1000", "1006"] : []);
	const wanted = typeof mouse === "function" ? mouse : (): boolean | "hover" => mouse;
	let mouseModes: string[] = [];
	const mouseSet = (on: boolean, modes = mouseModes): string => modes.map((mode) => `\x1b[?${mode}${on ? "h" : "l"}`).join("");
	const syncMouse = (): void => {
		const next = modesFor(wanted());
		if (next.join() === mouseModes.join()) return;
		out.write(mouseSet(false) + mouseSet(true, next));
		mouseModes = next;
	};
	const out = process.stdout;
	const screen = new Screen(out);
	let frame = 0;
	let stopped = false;
	let wake: (() => void) | undefined;
	const stop = (): void => {
		if (stopped) return;
		stopped = true;
		try {
			if (process.stdin.isTTY) process.stdin.setRawMode(false);
			if (mouseModes.length) out.write(mouseSet(false));
			screen.leave();
		} finally {
			process.exit(0);
		}
	};
	screen.enter();
	syncMouse();
	for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"] as const) process.on(signal, stop);
	out.on("error", stop);
	out.on("resize", () => {
		screen.invalidate();
		wake?.();
	});
	if (process.stdin.isTTY) {
		process.stdin.setRawMode(true);
		process.stdin.on("data", (data) => {
			try {
				if (onKey(data.toString()) === "quit") stop();
			} catch (error) {
				if (!(error instanceof Error)) throw error;
				screen.invalidate();
			}
			wake?.();
		});
		process.stdin.on("end", stop);
	}
	for (;;) {
		try {
			if (await shouldExit()) stop();
		} catch (error) {
			if (!(error instanceof Error)) throw error;
			screen.invalidate();
		}
		if (frame % 4 === 0) syncMouse();
		const width = Math.max(1, (out.columns || 80) - 1);
		try {
			screen.draw(await render(width, frame++));
		} catch (error) {
			screen.draw(errorLines(error instanceof Error ? error : String(error), width));
		}
		await new Promise<void>((resolve) => {
			const timer = setTimeout(resolve, delay());
			wake = () => {
				clearTimeout(timer);
				resolve();
			};
		});
		wake = undefined;
	}
}

export function controlRoom(store: UsageStore, agentDir: string): { render: (width: number, frame: number) => Promise<string[]>; onKey: (key: string) => "quit" | undefined } {
	const room = new ControlRoom();
	const herdr = new Herdr();
	const locator = new SessionLocator(join(agentDir, "sessions"));
	const live = {
		locator,
		contextWindow: (key: string | undefined): number | undefined => {
			if (!key) return undefined;
			const model = Object.values(store.models()).find((m) => `${m.provider}/${m.id}` === key);
			return model?.contextWindow;
		},
	};
	const visibleTasks = (): TaskActivity[] => (snapshot?.tasks ?? []).filter((task) => task.state !== "stale");

	async function askOwner(action: { kind: "task-stop" | "task-resume"; task: TaskActivity }): Promise<void> {
		const { task } = action;
		const pane = task.hostPid ? await herdr.paneOfProcess(task.hostPid) : undefined;
		if (!pane) {
			room.flash = `the session that owns ${task.name} is not in a Herdr pane; ask it there`;
			return;
		}
		await herdr.promptAgent(pane, taskRequest(action.kind, task));
		room.flash = `asked the owning session (${pane}) to ${action.kind === "task-stop" ? "stop" : "resume"} ${task.name}`;
	}
	let snapshot: Awaited<ReturnType<typeof collectActivity>> | undefined;
	let lastCollect = 0;
	let quota: string[] = [];
	let lastQuota = 0;

	async function perform(action: Exclude<RoomAction, { kind: "quit" }>): Promise<void> {
		if (action.kind === "task-stop" || action.kind === "task-resume") {
			try {
				await askOwner(action);
			} catch (error) {
				room.flash = `could not reach the owning session: ${error instanceof Error ? error.message.split("\n")[0] : String(error)}`;
			}
			lastCollect = 0;
			return;
		}
		const agent = snapshot?.agents.find((a) => a.paneId === action.paneId);
		const name = agent?.title || agent?.agent || action.paneId;
		try {
			if (action.kind === "focus") await herdr.focusAgent(action.paneId);
			else if (action.kind === "prompt") await herdr.promptAgent(action.paneId, action.text);
			else await herdr.interruptAgent(action.paneId);
			room.flash = action.kind === "focus" ? `jumped to ${name}` : action.kind === "prompt" ? `steered ${name}` : `interrupted ${name}`;
		} catch (error) {
			room.flash = `could not reach ${name}: ${error instanceof Error ? error.message.split("\n")[0] : String(error)}`;
		}
		lastCollect = 0;
	}

	return {
		render: async (width, frame) => {
			if (!snapshot || Date.now() - lastCollect >= 2_000) {
				snapshot = await collectActivity(Date.now(), live);
				lastCollect = Date.now();
			}
			if (Date.now() - lastQuota >= 10_000) {
				quota = quotaLines(buildDashboard({ store, ledgerDays: {}, steeringAvailable: false, now: Date.now() }));
				lastQuota = Date.now();
			}
			const selected = room.mode === "agents" ? room.selectedAgent(snapshot.agents) : undefined;
			const selectedTask = room.mode === "tasks" ? room.selectedTaskOf(visibleTasks()) : undefined;
			return renderActivity({ ...snapshot, at: Date.now() }, width, frame, [`\x1b[38;5;244m ${room.hint()}\x1b[0m`], {
				...(selected ? { selectedPane: selected.paneId } : {}),
				...(selectedTask ? { selectedTask: selectedTask.id } : {}),
				quota,
			});
		},
		onKey: (key) => {
			const action = room.mode === "tasks" && room.draft === undefined ? room.keyInTasks(key, visibleTasks()) : room.key(key, snapshot?.agents ?? []);
			if (action?.kind === "quit") return "quit";
			if (action) void perform(action);
			return undefined;
		},
	};
}
