import { focused, home, panes } from "herdr";
import { explain, liveSession, monitorOwners, panelDir, panelSnapshot, requestPanelAction, safe, settleRequests } from "./remote.js";
import { keepWatching } from "./watch.js";

const STALE_MS = 24 * 3600_000;
export const LIVE = new Set(["sending", "queued", "running"]);

export class Session {
  constructor(cx) {
    this.cache = new Map(); // "<rel>|<machine>" -> the parsed snapshot (null when absent)
    this.stale = new Set();
    this.loading = new Map();
    // The usual folder until paths.json is read, so the panel never waits on that read to show a session.
    this.dir = `${home()}/.omo/agent/agent-mods`;
    this.invalid = new Set(); // keys whose file was there but not (yet) parsable, as in the middle of a write
    this.pending = new Map();
    this.outcomes = new Map();
    this.settling = false;
    cx.spawn(async (cx) => {
      const dir = await panelDir(cx, "omo-bots");
      if (dir !== this.dir) { this.dir = dir; this.cache.clear(); this.loading.clear(); }
      cx.notify();
      this.check = keepWatching(cx, `${this.dir}/dashboard`, (changed, cx) => {
        if (!changed || changed.some((path) => path.endsWith(".result.json"))) this.settle(cx);
        // Everything: every file of this machine.
        const touched = [...this.cache.keys()].filter((key) => { const [file, on] = key.split("|"); return !on && !this.stale.has(key) && (!changed || changed.some((path) => path.endsWith(`/${file}`))); });
        if (!touched.length) return;
        for (const key of touched) this.stale.add(key);
        cx.notify();
      });
    });
    // Snapshots on other machines can't be watched; one with a delivery in flight, or one caught mid-write, is re-read too.
    cx.timer.every(5000, (cx) => {
      const due = [...this.cache].filter(([key, snap]) => key.split("|")[1] || this.invalid.has(key) || snap?.deliveries?.some((d) => LIVE.has(d.state)));
      if (!due.length) return;
      for (const [key] of due) this.stale.add(key);
      cx.notify();
    });
    cx.timer.every(1000, (cx) => { this.settle(cx); this.check?.(cx); });
  }

  read(rel, on, cx) {
    return panelSnapshot(this, rel, on, cx);
  }

  // The focused OmO terminal with a fresh bots snapshot, else another one in the tab; null when no session on the
  // current build is in the tab.
  pick(cx) {
    if (!this.dir) return null;
    const f = focused();
    const all = panes();
    const inTab = all.filter((p) => p.tab === f?.tab && p.terminal).map((p) => p.terminal);
    const own = new Set([f?.terminal, ...inTab].filter(Boolean));
    const owners = () => (f ? monitorOwners(f.tab, all, (address) => this.read(`dashboard/agents/${safe(address)}.json`, null, cx)) : []);
    for (const list of [() => own, owners]) for (const address of list()) {
      const [on, id] = address.includes("/") ? address.split("/") : [null, address];
      // A report alone cannot carry context. Never substitute the launcher or another pane.
      const live = liveSession(address, all.find(p => p.terminal === address), () => null);
      if (live?.report.ssh) return null;
      const snap = this.read(`dashboard/bots/${safe(id)}.json`, on, cx);
      if (snap && Date.now() - (snap.updatedAt ?? 0) < STALE_MS) return { address, on, id, snap };
      if (live) return null;
    }
    return null;
  }

  // An outcome that didn't come from a request (a direct send, a refused action).
  tell(key, state, text) {
    this.outcomes.set(key, { state, text, at: Date.now() });
  }

  // Sends one request and keeps its outcome under `key` (the place that asked): pending, then the session's answer.
  // `at` stays the time of asking, so a place can tell which deliveries came after it.
  ask(found, key, body, labels, cx) {
    if (!found?.snap || this.pick(cx)?.snap !== found.snap) return;
    const at = Date.now();
    this.outcomes.set(key, { state: "pending", text: labels.pending, at, via: "session" });
    cx.spawn(async (cx) => {
      let result;
      try {
        const rid = await requestPanelAction(this.dir, found.on, found.id, body);
        result = await new Promise((resolve) => this.pending.set(rid, { on: found.on, id: found.id, resolve, at: Date.now() }));
      } catch (e) { result = { ok: false, error: e?.message ?? String(e) }; }
      this.outcomes.set(key, result.ok ? { state: "ok", text: labels.ok, at, via: "session" } : { state: "bad", text: `${labels.fail}: ${explain(result.error, "bot actions")}`, at, via: "session" });
      cx.notify();
    });
    cx.notify();
  }

  settle(cx) {
    settleRequests(this, cx);
  }
}
