import { redactSecrets } from "../../shared/data.ts";
import { BROWSER_SKILLS, browserInventory, routeBrowser, type BrowserInventory } from "./browser.ts";
import { routingSubject, type Turn } from "./context.ts";
import { explicitSkills } from "./detect.ts";
import { effort } from "./effort.ts";
import { classifierPrompt, MAX_SKILLS, parseRoute, ruleRoute, type SkillInfo, type TxCatalog, type TxRoute } from "./route.ts";

const GENERIC_MCP = new Set(["mcp_list_resources", "mcp_read_resource"]);
const MAX_GROUP_TOOLS = 6;
interface ToolLike { readonly name: string; readonly description?: string; readonly namespace?: { name: string; description?: string }; readonly searchGroup?: string; readonly exposure?: string }

/** Categories as the `task` tool lists them ("- name: description" lines after "Available categories"). */
export function categoriesFrom(tools: readonly ToolLike[]): SkillInfo[] {
	const description = tools.find(t => t.name === "task")?.description ?? "";
	const start = description.indexOf("Available categories");
	if (start < 0) return [];
	const out: SkillInfo[] = [];
	for (const [, name, detail] of description.slice(start).matchAll(/^\s*- ([a-z][\w-]*): (.+)$/gm))
		if (name && detail) out.push({ name, description: detail });
	return out;
}

/** Group MCP and deferred extension tools by the name used for discovery. */
export function connectorsFrom(tools: readonly ToolLike[]): SkillInfo[] {
	const groups = new Map<string, { description: string; tools: string[] }>();
	for (const tool of tools) {
		if (GENERIC_MCP.has(tool.name)) continue;
		const mcp = /^mcp_{1,2}([^_]+)_/.exec(tool.name)?.[1];
		const key = tool.namespace?.name ?? (mcp ? `mcp_${mcp}` : tool.exposure === "search" ? tool.searchGroup : undefined);
		if (!key) continue;
		const group = groups.get(key) ?? { description: tool.namespace?.description ?? "", tools: [] };
		group.tools.push(tool.name);
		groups.set(key, group);
	}
	return [...groups].map(([name, g]) => ({
		name,
		description: `${g.description ? `${g.description} ` : ""}tools: ${g.tools.slice(0, MAX_GROUP_TOOLS).join(", ")}${g.tools.length > MAX_GROUP_TOOLS ? ", ..." : ""}`,
	}));
}

interface RoutingInput { readonly request: string; readonly history: readonly Turn[] }
interface Selection extends RoutingInput { readonly subject: string; readonly explicit: readonly string[] }
type Routed = TxRoute & { readonly fallback?: string };

async function classifyRoute(input: Selection, catalog: TxCatalog, classify: (prompt: string) => Promise<string | undefined>): Promise<Routed> {
	const { request, history, subject, explicit } = input;
	try {
		const choices = explicit.length ? { ...catalog, skills: catalog.skills.filter(s => explicit.includes(s.name)) } : catalog;
		const raw = await classify(classifierPrompt(request, choices, history));
		const parsed = raw ? parseRoute(raw, catalog) : undefined;
		if (!parsed) return { ...ruleRoute(subject, catalog), fallback: raw ? "unreadable router reply" : "empty router reply" };
		const { tier, reason } = effort(subject, parsed.tier);
		return {
			...parsed, tier, reason: history.length || tier !== parsed.tier ? reason : parsed.reason,
			delegation: tier === "quick" ? [] : parsed.delegation,
		};
	} catch (error) {
		return { ...ruleRoute(subject, catalog), fallback: history.length ? "router unavailable" : redactSecrets(error instanceof Error ? error.message : String(error)) };
	}
}

export async function routeRequest(input: string | RoutingInput, catalog: TxCatalog, classify: (prompt: string) => Promise<string | undefined>, browsers?: BrowserInventory): Promise<Routed> {
	const turn = typeof input === "string" ? { request: input, history: [] } : input;
	const explicit = explicitSkills(turn.request, catalog.skills);
	const subject = routingSubject(turn.request, turn.history);
	const route = await classifyRoute({ ...turn, subject, explicit }, catalog, classify);
	const browser = routeBrowser(subject, browsers ?? browserInventory(catalog.skills.map(s => s.name)), explicit);
	if (explicit.length) return { ...route, skills: explicit.map(name => ({ name, mode: null })), via: "explicit", ...(browser && { browser }) };
	if (!browser) return route;
	const browserSkills = new Set<string>(Object.values(BROWSER_SKILLS));
	const chosen = browser.choice && browser.choice !== "webview" ? BROWSER_SKILLS[browser.choice] : undefined;
	const others = route.skills.filter(pick => !browserSkills.has(pick.name));
	return { ...route, skills: [...(chosen ? [{ name: chosen, mode: null }] : []), ...others].slice(0, MAX_SKILLS), browser };
}
