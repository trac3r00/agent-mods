import { contractTests, flush, type Fixture } from "../formal/wave3/harness.ts";

type Guard = "the generation check" | "the mounted check" | "admission control after exit" | "the drain before exit";

function desktop(missing?: Guard): Fixture {
	const replies: (ReturnType<typeof Promise.withResolvers<void>> | undefined)[] = [undefined, undefined];
	const view = {
		generation: 0, mounted: true, shown: 0,
		async load(reply: Promise<void>) {
			const mine = ++this.generation;
			this.shown = 0;
			await reply;
			if (!this.mounted && missing !== "the mounted check") return;
			if (mine !== this.generation && missing !== "the generation check") return;
			this.shown = mine;
		},
	};
	const host = {
		app: "open", work: "none", timedOut: false, readyToExit: false,
		opening: Promise.withResolvers<void>(), settled: Promise.withResolvers<void>(), deadline: Promise.withResolvers<void>(),
		async start() {
			if (this.app !== "open" || (this.work !== "none" && this.work !== "settled")) return;
			this.work = "opening";
			this.opening = Promise.withResolvers();
			this.settled = Promise.withResolvers();
			await this.opening.promise;
			this.work = this.app === "open" || missing === "admission control after exit" ? "running" : "none";
		},
		stop() {
			if (this.work === "running") this.work = "stopping";
		},
		async exit() {
			if (this.app !== "open") return;
			this.app = "draining";
			this.stop();
			if (this.work === "stopping" && missing !== "the drain before exit") await Promise.race([this.settled.promise, this.deadline.promise]);
			this.readyToExit = true;
		},
	};
	const reply = (slot: number) => async () => {
		replies[slot]?.resolve();
		replies[slot] = undefined;
		await flush();
	};
	return {
		actions: {
			invoke: () => {
				const slot = replies.indexOf(undefined);
				if (!view.mounted || host.app !== "open" || view.generation === 3 || slot < 0) return;
				const answer = replies[slot] = Promise.withResolvers<void>();
				void view.load(answer.promise);
			},
			firstReplies: reply(0),
			secondReplies: reply(1),
			closeWindow: () => {
				view.mounted = false;
				view.shown = 0;
			},
			reopenWindow: () => {
				if (view.mounted || host.app !== "open" || view.generation === 3) return;
				view.mounted = true;
				view.generation++;
			},
			requestStart: () => { void host.start(); },
			startOpens: async () => {
				if (host.app === "exited") return;
				host.opening.resolve();
				await flush();
			},
			requestStop: () => host.stop(),
			workSettles: async () => {
				if (host.work !== "stopping" || host.app === "exited") return;
				host.work = "settled";
				host.settled.resolve();
				await flush();
			},
			requestExit: async () => {
				void host.exit();
				await flush();
			},
			drainDeadline: async () => {
				if (host.app !== "draining" || host.work !== "stopping") return;
				host.timedOut = true;
				host.deadline.resolve();
				await flush();
			},
			finishExit: () => {
				if (host.app === "draining" && host.readyToExit) host.app = "exited";
			},
		},
		state: () => ({ generation: view.generation, mounted: view.mounted, shown: view.shown, app: host.app, work: host.work, timedOut: host.timedOut }),
	};
}

contractTests<Guard>({
	model: "formal/wave3/tauri-ipc.tla.ts",
	fixture: desktop,
	observe: ({ generation = 0, mounted = false, shown = 0, app = "", work = "", timedOut = false }) =>
		({ generation, mounted, shown, app, work, timedOut }),
	weakenings: [
		{
			guard: "the generation check", from: "first = 0;\n\tif (mounted && reply === generation)", to: "first = 0;\n\tif (mounted)",
			breaks: "onlyTheLatestReplyIsShown", harm: { generation: 2, shown: 1 },
			schedule: ["invoke", "invoke", "firstReplies"],
		},
		{
			guard: "the mounted check", from: "first = 0;\n\tif (mounted && reply === generation)", to: "first = 0;\n\tif (reply === generation)",
			breaks: "onlyTheLatestReplyIsShown", harm: { mounted: false, shown: 1 },
			schedule: ["invoke", "closeWindow", "firstReplies"],
		},
		{
			guard: "admission control after exit", from: 'app === "open" ? "running" : "none"', to: '"running"',
			breaks: "noWorkStartsAfterExitRequest", harm: { app: "draining", work: "running" },
			schedule: ["requestStart", "requestExit", "startOpens"],
		},
		{
			guard: "the drain before exit", from: ' || (work === "stopping" && !timedOut)', to: "",
			breaks: "exitWaitsOrReportsLoss", harm: { app: "exited", work: "stopping", timedOut: false },
			schedule: ["requestStart", "startOpens", "requestExit", "finishExit"],
		},
	],
});
