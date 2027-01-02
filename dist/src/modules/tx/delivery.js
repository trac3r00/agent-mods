import { BROWSER_SKILLS } from "./browser.js";
import { AFTER, BEFORE, mask, referenceCount } from "./detect.js";
import { reportsProblem } from "./flow.js";
import { MAX_CONNECTORS, MAX_SKILLS } from "./route.js";
const UI = /\b(?:ui|ux|front[- ]?end|dashboard|layout|component|css|web ?page|web ?app)\b|프론트엔드|대시보드|레이아웃|화면|컴포넌트|웹\s*(?:앱|페이지)|(?:app|앱)\s*디자인/gi;
const REFACTOR = /\b(?:refactor|restructure|rearchitect)\b|리팩[터토]링|구조\s*개편/i;
const CODE = /\b(?:api|cli|sdk|app|server|backend|architecture|database|code|function|module|feature|parser|plugin|implement|integration|auth|cache)\b|\.(?:[cm]?[jt]sx?|py|go|rs|swift|kt)\b|아키텍[처쳐]|코드|함수|모듈|기능|백엔드|서버|데이터베이스|마이그레이션|플러그인|애플리케이션|로그인|인증|권한\s*관리|캐시|(?:^|\s)앱(?:을|에|에서|\s|$)/i;
const TEST_ONLY = /^(?:please )?(?:write|add|fix|update|run|create)\b[^.;\n]{0,40}\btests?\b|테스트\s*만|(?:테스트|회귀\s*검사)(?:를|도)?\s*(?:추가|작성|실행|수정|구현|만들|진행)/i;
const COMBINED = /\b(?:and|then)\b|만들고|하고|(?:구현|추가|수정|변경)해서|한\s*뒤|그리고|고\s+회귀|테스트도|[.!;]\s*(?:회귀\s*)?테스트/i;
const PERFORMANCE = /최적화|성능\s*개선|속도\s*개선|\b(?:optimi[zs]e|make .+ faster|reduce latency)\b/i;
const BUILD = /만들어|구현\s*(?:해|ㄱㄱ)|개발해|\b(?:build|implement|create)\b/i;
const LIBRARY_DOCS = /\b(?:latest|current|official|versioned)\s+(?:[\w.-]+\s+){0,2}(?:docs|documentation)\b|(?:최신|공식)\s*(?:라이브러리|프레임워크|sdk|api)\s*문서/i;
const SPECIALIST = new Set(["finish-pr", "init", "moffice", "messenger", "notes", "mac-apps", "reorient"]);
const PROTOTYPE = /\b(?:prototype|demo|mockup|spike|proof of concept|poc)\b|시안|프로토타입|데모|목업|예제만|샘플만/gi;
const PRODUCT = /\b(?:app|application|service|platform|website|product|project|cli|library)$/i;
const FEATURE = /\b(?:feature|workflow|endpoint|api|dashboard|integration|export|import|pagination|view)$/i;
const NEW_PRODUCT = /(?:앱|애플리케이션|서비스|플랫폼|웹사이트|제품|프로젝트|CLI|라이브러리)(?:을|를)?\s*(?:(?:처음부터|새로)\s*)?(?:만들|구현|개발|완성)/i;
const NEW_FEATURE = /(?:기능|대시보드|화면|연동|내보내기|가져오기|API)(?:을|를|만)?\s*(?:새로\s*)?(?:만들|구현|개발|추가)/i;
const SUPPORT_ONLY = /^(?:please\s+)?(?:add|build|create|implement|write)\s+(?:(?:a|an|the|new|unit|integration|regression|e2e)\s+)*(?:tests?|docs?|readme|examples?|pr|pull request|release notes)\b|(?:테스트|문서|설명|계획|검토|분석|예시)만/i;
/** Classify the intended change, never an instruction to execute it. */
export function acceptanceProfile(request) {
    const text = mask(request).trim();
    if (/^(?:(?:\$|\/skill:)max-build\s+)?(?:prompt|--preview|preview|harness)\b/i.test(text))
        return;
    for (const m of text.matchAll(PROTOTYPE)) {
        if (!refused(text, m[0], m.index) && !/\bnot (?:just )?a\s+$/i.test(text.slice(0, m.index)))
            return;
    }
    let feature = false;
    for (const clause of text.split(/[,.;!?\n]|\b(?:and|but|then)\b/i)) {
        const action = clause.trim();
        if (SUPPORT_ONLY.test(action) || /\b(?:don['’]t|do not|never|skip|without)\s+(?:build|create|implement|add)\b|(?:만들|구현하|개발하|추가하)지\s*(?:마|말)/i.test(action))
            continue;
        const verb = /\b(build|create|implement|develop|add)\s+(.+)/i.exec(action);
        const object = verb?.[2]?.split(/\s+(?:to|in|on|for|from|with|using|without|that|which|where|as)\s+/i, 1)[0] ?? "";
        if (NEW_PRODUCT.test(action) || (verb?.[1]?.toLowerCase() !== "add" && PRODUCT.test(object)))
            return "product";
        if (NEW_FEATURE.test(action) || FEATURE.test(object)
            || /\badd\s+.+\s+to\s+(?:(?:the|our|my|existing|current)\s+)*(?:app|application|service|product|cli)\b/i.test(action))
            feature = true;
    }
    return feature ? "feature" : undefined;
}
export function refused(text, name, at = text.toLowerCase().indexOf(name)) {
    const after = text.slice(at + name.length, at + name.length + 22);
    return at >= 0 && (BEFORE.test(text.slice(Math.max(0, at - 40), at)) || AFTER.test(after) || /^\s*(?:은|는|을|를)?\s*(?:말고|대신|빼고|제외)/.test(after));
}
/** Only the resolved flow can authorize a delivery brief. A classifier suggestion alone cannot. */
export function deliveryRoute(route, { request, catalog, policy }) {
    const { flow } = policy;
    if (route.via === "explicit")
        return { route: route.skills.some(s => s.name === "swarm") ? { ...route, delegation: [] } : route };
    if (flow === "plan")
        return { route: { ...route, skills: [] } };
    const text = mask(request).trim();
    const available = new Set(catalog.skills.filter(s => !/\bUse only as\b/i.test(s.description)).map(s => s.name));
    const surfaces = [...text.matchAll(UI)];
    const ui = surfaces.some(m => !refused(text, m[0], m.index));
    const permitted = (name) => available.has(name) && !refused(text, name)
        && !(flow === "deliver" && name === "eli10")
        && !(policy.verification && (name === "max-test" || name === "max-qa"))
        && !(!ui && surfaces.length && (name === "frontend" || name === "visual-qa"));
    const profile = flow === "deliver" && permitted("max-build") ? acceptanceProfile(text) : undefined;
    const chosen = route.skills.filter(s => permitted(s.name) && (flow === "deliver" || !["max-build", "max-fast", "refactor"].includes(s.name))
        && !(profile && SPECIALIST.has(s.name)));
    const noDocs = refused(text, "context7");
    const context7 = (name) => /^mcp_{1,2}context7$/.test(name);
    const filtered = noDocs ? route.connectors.filter(name => !context7(name)) : route.connectors;
    const picked = (skills) => ({ route: { ...route, skills, connectors: filtered } });
    if (flow !== "deliver" || route.tier === "quick" || policy.review || chosen.some(s => SPECIALIST.has(s.name)))
        return picked(chosen);
    const combined = Boolean(profile) || COMBINED.test(text);
    const specialist = !combined && TEST_ONLY.test(text) ? "max-test"
        : !combined && PERFORMANCE.test(text) && !BUILD.test(text) ? "max-fast" : undefined;
    if (specialist) {
        if (chosen.some(s => s.name === specialist) || !permitted(specialist))
            return picked(chosen);
        return picked([{ name: specialist, mode: null }, ...chosen.filter(s => s.name !== "max-build")].slice(0, MAX_SKILLS));
    }
    const refactor = REFACTOR.test(text);
    const bug = reportsProblem(text);
    const code = Boolean(profile) || ui || refactor || bug || CODE.test(text);
    const build = BUILD.test(text) && (!chosen.length || route.browser || chosen.some(s => s.name === "max-build"));
    if (!code && !build)
        return picked(chosen);
    const skills = [];
    const add = (name, mode = null) => {
        if (skills.length < MAX_SKILLS && permitted(name) && !skills.some(s => s.name === name))
            skills.push({ name, mode });
    };
    const browser = route.browser?.choice;
    if (browser && browser !== "webview")
        add(BROWSER_SKILLS[browser]);
    const testLedRepair = chosen.some(s => s.name === "max-test") && /\b(?:fix|repair)\b|고쳐/i.test(text) && !combined;
    if (!testLedRepair)
        add("max-build");
    if (ui)
        add("frontend");
    if (bug)
        add("debugging");
    if (refactor)
        add("refactor");
    if (ui)
        add("visual-qa");
    for (const pick of chosen)
        add(pick.name, pick.mode);
    if (code)
        add("programming");
    const docs = LIBRARY_DOCS.test(text) && !noDocs ? catalog.connectors.find(c => context7(c.name)) : undefined;
    const connectors = docs ? [...new Set([docs.name, ...filtered])].slice(0, MAX_CONNECTORS) : filtered;
    const references = referenceCount(request);
    const software = code || skills.some(s => s.name === "programming");
    return {
        route: { ...route, skills, connectors, ...(references && { references }),
            ...(profile && !policy.verification && skills.some(s => s.name === "max-build") && { acceptance: profile }) },
        delivery: !software ? "build" : route.tier === "heavy" ? "architecture" : "code",
    };
}
