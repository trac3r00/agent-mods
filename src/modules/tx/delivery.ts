import { BROWSER_SKILLS } from "./browser.ts";
import { AFTER, BEFORE, mask, referenceCount } from "./detect.ts";
import { reportsProblem, type Policy } from "./flow.ts";
import { MAX_CONNECTORS, MAX_SKILLS, type SkillPick, type TxCatalog, type TxRoute } from "./route.ts";

const UI = /\b(?:ui|ux|front[- ]?end|dashboard|layout|component|css|web ?page|web ?app)\b|프론트엔드|대시보드|레이아웃|화면|컴포넌트|웹\s*(?:앱|페이지)|(?:app|앱)\s*디자인/gi;
const REFACTOR = /\b(?:refactor|restructure|rearchitect)\b|리팩[터토]링|구조\s*개편/i;
const CODE = /\b(?:api|cli|sdk|app|server|backend|architecture|database|code|function|module|feature|parser|plugin|implement|integration|auth|cache)\b|\.(?:[cm]?[jt]sx?|py|go|rs|swift|kt)\b|아키텍[처쳐]|코드|함수|모듈|기능|백엔드|서버|데이터베이스|마이그레이션|플러그인|애플리케이션|로그인|인증|권한\s*관리|캐시|(?:^|\s)앱(?:을|에|에서|\s|$)/i;
const TEST_ONLY = /^(?:please )?(?:write|add|fix|update|run|create)\b[^.;\n]{0,40}\btests?\b|테스트\s*만|(?:테스트|회귀\s*검사)(?:를|도)?\s*(?:추가|작성|실행|수정|구현|만들|진행)/i;
const COMBINED = /\b(?:and|then)\b|만들고|하고|(?:구현|추가|수정|변경)해서|한\s*뒤|그리고|고\s+회귀|테스트도|[.!;]\s*(?:회귀\s*)?테스트/i;
const PERFORMANCE = /최적화|성능\s*개선|속도\s*개선|\b(?:optimi[zs]e|make .+ faster|reduce latency)\b/i;
const BUILD = /만들어|구현\s*(?:해|ㄱㄱ)|개발해|\b(?:build|implement|create)\b/i;
const LIBRARY_DOCS = /\b(?:latest|current|official|versioned)\s+(?:[\w.-]+\s+){0,2}(?:docs|documentation)\b|(?:최신|공식)\s*(?:라이브러리|프레임워크|sdk|api)\s*문서/i;
const SPECIALIST = new Set(["finish-pr", "init", "moffice", "messenger", "notes", "mac-apps", "reorient", "eli5"]);

interface DeliveryInput {
	readonly request: string;
	readonly catalog: TxCatalog;
	readonly policy: Policy;
}

export function refused(text: string, name: string, at = text.toLowerCase().indexOf(name)): boolean {
	const after = text.slice(at + name.length, at + name.length + 22);
	return at >= 0 && (BEFORE.test(text.slice(Math.max(0, at - 40), at)) || AFTER.test(after) || /^\s*(?:은|는|을|를)?\s*(?:말고|대신|빼고|제외)/.test(after));
}

/** Only the resolved flow can authorize a delivery brief. A classifier suggestion alone cannot. */
export function deliveryRoute(route: TxRoute, { request, catalog, policy }: DeliveryInput): { readonly route: TxRoute; readonly delivery?: Policy["delivery"] } {
	const { flow } = policy;
	if (route.via === "explicit") return { route: route.skills.some(s => s.name === "swarm") ? { ...route, delegation: [] } : route };
	if (flow === "plan") return { route: { ...route, skills: [] } };
	const text = mask(request).trim();
	const available = new Set(catalog.skills.filter(s => !/\bUse only as\b/i.test(s.description)).map(s => s.name));
	const surfaces = [...text.matchAll(UI)];
	const ui = surfaces.some(m => !refused(text, m[0], m.index));
	const permitted = (name: string) => available.has(name) && !refused(text, name)
		&& !(policy.verification && (name === "max-test" || name === "max-qa"))
		&& !(!ui && surfaces.length && (name === "frontend" || name === "visual-qa"));
	const chosen = route.skills.filter(s => permitted(s.name) && (flow === "deliver" || !["max-build", "max-fast", "refactor"].includes(s.name)));
	const noDocs = refused(text, "context7");
	const context7 = (name: string) => /^mcp_{1,2}context7$/.test(name);
	const filtered = noDocs ? route.connectors.filter(name => !context7(name)) : route.connectors;
	const picked = (skills: readonly SkillPick[]) => ({ route: { ...route, skills, connectors: filtered } });
	if (flow !== "deliver" || route.tier === "quick" || policy.review || chosen.some(s => SPECIALIST.has(s.name))) return picked(chosen);
	const combined = COMBINED.test(text);
	const specialist = !combined && TEST_ONLY.test(text) ? "max-test"
		: !combined && PERFORMANCE.test(text) && !BUILD.test(text) ? "max-fast" : undefined;
	if (specialist) {
		if (chosen.some(s => s.name === specialist) || !permitted(specialist)) return picked(chosen);
		return picked([{ name: specialist, mode: null }, ...chosen.filter(s => s.name !== "max-build")].slice(0, MAX_SKILLS));
	}
	const refactor = REFACTOR.test(text);
	const bug = reportsProblem(text);
	const code = ui || refactor || bug || CODE.test(text);
	const build = BUILD.test(text) && (!chosen.length || route.browser || chosen.some(s => s.name === "max-build"));
	if (!code && !build) return picked(chosen);

	const skills: SkillPick[] = [];
	const add = (name: string, mode: string | null = null) => {
		if (skills.length < MAX_SKILLS && permitted(name) && !skills.some(s => s.name === name)) skills.push({ name, mode });
	};
	const browser = route.browser?.choice;
	if (browser && browser !== "webview") add(BROWSER_SKILLS[browser]);
	const testLedRepair = chosen.some(s => s.name === "max-test") && /\b(?:fix|repair)\b|고쳐/i.test(text) && !combined;
	if (!testLedRepair) add("max-build");
	if (ui) add("frontend");
	if (bug) add("debugging");
	if (refactor) add("refactor");
	if (ui) add("visual-qa");
	for (const pick of chosen) add(pick.name, pick.mode);
	if (code) add("programming");

	const docs = LIBRARY_DOCS.test(text) && !noDocs ? catalog.connectors.find(c => context7(c.name)) : undefined;
	const connectors = docs ? [...new Set([docs.name, ...filtered])].slice(0, MAX_CONNECTORS) : filtered;
	const references = referenceCount(request);
	const software = code || skills.some(s => s.name === "programming");
	return {
		route: { ...route, skills, connectors, ...(references && { references }) },
		delivery: !software ? "build" : route.tier === "heavy" ? "architecture" : "code",
	};
}
