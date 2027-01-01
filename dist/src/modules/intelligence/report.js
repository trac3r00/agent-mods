import { posix } from "node:path";
import { isRecord } from "../../shared/data.js";
import { requestBody, visibleText } from "../tx/context.js";
import { acceptanceProfile } from "../tx/delivery.js";
import { purpose, questionTool, restrictedVerification } from "../tx/flow.js";
const RUN = /^(?:bash|eval|powershell|bash_output|run_tests|test)$/;
const EDIT = /^(?:apply_patch|edit|write)$/;
const PR_RECEIPT = /\/pull\/(\d+)\b|\bPR\s*#(\d+)\b/gi;
const PASS = /\b(?:tests? (?:all )?passed|test suite passed)\b|(?:^|[.!]\s+)all tests pass[.!]?$|테스트(?:가|는)?\s*(?:\d+\s*개\s*)?(?:모두\s*|전부\s*)?통과(?:했|함|됐|입니다|[.!]|$)/im;
const PASSED_COUNT = /\b(\d+)\s+(?:tests?\s+)?pass(?:ed)?\b|\bpass\s+(\d+)\b|테스트\s*(\d+)\s*개\s*(?:모두\s*)?통과/i;
const FAILED = /\b[1-9]\d*\s+(?:tests?\s+)?(?:fail(?:ed|ures?)?|errors?)\b|\b(?:fail|errors?)\s+[1-9]\d*\b|\btests? failed\b|테스트\s*실패/i;
const NONZERO = /\b(?:exited with code|exit(?:[ _]code)?[:=]?)\s*-?[1-9]\d*\b/i;
const CREATED = /(?:\b(?:created|added|wrote)\s+(?:the file\s+)?`([^`\n]+)`|`([^`\n]+)`(?:을|를)?\s*(?:생성|작성|추가)(?:했|함|완료))/gi;
const OPENED = /\b(?:opened|created|submitted) (?:a |the )?(?:draft )?(?:PR|pull request)\b|\bPR(?:\s*#\d+)?(?:을|를)?\s*(?:열었|만들었|생성했|올렸|생성\s*완료)/i;
const REQUEST_PR = /\b(?:open|create|submit|raise) (?:a |the )?(?:draft )?(?:PR|pull request)\b|(?:PR|풀\s*리퀘스트)(?:을|를|도|까지)?\s*(?:만들어|열어|올려|생성해|작성해)/i;
const LIMIT = /\b(?:not|never|don['’]t|without|avoid|how|example|plan only|report only)\b|금지|말고|하지\s*마|방법|예시|설명|계획만/i;
const BLOCKED = /승인|권한|차단|진행\s*중|실행\s*중|불가|실패|막혔|대기|확인\s*필요|\b(?:blocked|pending|running|permission|approval|failed|unable|cannot|can't|uncertain|in progress)\b/i;
const CHOICE = /(?:어느|어떤|무엇|뭘|둘 중|중에서)[^?\n]{0,100}(?:할까요|하실|선택|원하|하시겠|좋을까요|좋으세요)|(?:선택|결정)해\s*(?:주세요|줘)|\b(?:which (?:one|option|[^\n?]{1,50} (?:do|would|should) (?:you|we|I))|do you prefer|please (?:choose|select) (?:one|between))\b/i;
const PERMISSION = /권한|승인|허가|허용\s*(?:또는|\/)\s*거부|삭제|결제|구매|배포|커밋|푸시|발송|\b(?:may I|can I|permission|approv(?:e|al)|allow or deny|delete|purchase|deploy|commit|push|send)\b/i;
const ASK_FIRST = /(?:결정|선택|정하기|고르기)\s*(?:하기\s*)?전에.{0,40}(?:물어|질문)|ask me before (?:choosing|deciding|selecting)/i;
const ASSUMED = /(?:일단|우선|임의로).{1,60}(?:진행|결정|선택|적용)(?:했|하겠)|\bI(?:'ll| will) (?:assume|go with|choose|use)\b/i;
function count(text) {
    const match = PASSED_COUNT.exec(text);
    return match?.[1] ?? match?.[2] ?? match?.[3];
}
function receipts(text) {
    return [...text.matchAll(PR_RECEIPT)].map(m => m[1] ?? m[2]);
}
const fileKey = (path) => posix.normalize(path.replaceAll("\\", "/"));
function evidence(turn) {
    const calls = new Map();
    const files = new Set();
    const prs = new Set();
    let tests;
    let edited = false;
    let acceptance;
    let required;
    let contract;
    for (const message of turn) {
        if (message.role === "assistant" && Array.isArray(message.content)) {
            for (const part of message.content) {
                if (part.type !== "toolCall" || part.name !== "write" || !isRecord(part.arguments))
                    continue;
                const path = part.arguments.path ?? part.arguments.file_path;
                if (typeof path === "string")
                    calls.set(part.id, path);
            }
        }
        if (message.role !== "toolResult")
            continue;
        const { toolName, isError } = message;
        if (!RUN.test(toolName) && !EDIT.test(toolName) && !/(?:open|create)_pull_request/i.test(toolName))
            continue;
        const text = visibleText(message.content);
        const failed = isError || NONZERO.test(text);
        if (RUN.test(toolName)) {
            for (const line of text.split(/\r?\n/)) {
                if (!/^(?:delivery (?:required|failed|ok)|scope):/.test(line))
                    continue;
                acceptance = undefined;
                const mark = /^delivery (required|ok): ((product|feature) \((\d+) checks\) [0-9a-f]{16})$/.exec(line);
                if (!mark || Number(mark[4]) < (mark[3] === "product" ? 7 : 3))
                    continue;
                if (mark[1] === "required" && !contract) {
                    contract = mark[2];
                    required = mark[3] === "product" ? "product" : "feature";
                }
                if (!failed && mark[1] === "ok" && mark[2] === contract)
                    acceptance = required;
            }
        }
        if (RUN.test(toolName) && (PASSED_COUNT.test(text) || PASS.test(text) || FAILED.test(text) || (isError && /test/i.test(text))))
            tests = failed || FAILED.test(text) || count(text) === "0" ? undefined : text;
        if (failed)
            continue;
        if (EDIT.test(toolName)) {
            edited = true;
            acceptance = undefined;
            tests = undefined;
            const path = calls.get(message.toolCallId);
            if (path)
                files.add(fileKey(path));
            for (const m of text.matchAll(/^(?:add|write):\s*(.+)$/gim))
                files.add(fileKey(m[1].trim()));
        }
        else {
            for (const line of text.split("\n")) {
                if (/\b(?:closed|merged|failed|error)\b|닫힘|병합됨|실패/i.test(line))
                    continue;
                if (!OPENED.test(line) && !/^\s*https?:\/\/\S+\/pull\/\d+\/?\s*$/i.test(line))
                    continue;
                for (const id of receipts(line))
                    if (id)
                        prs.add(id);
            }
        }
    }
    return { files, prs, tests, edited, required, acceptance };
}
function waiting(text) {
    return /승인|권한|차단|불가|중단|막혔|대기|(?:진행|실행)\s*중|\b(?:blocked|pending|running|waiting|permission|approval|uncertain|in progress|cancelled|canceled)\b/i.test(text);
}
function handoffWaiting(text) {
    if (!waiting(text))
        return false;
    if (!/\b(?:done|complete|completed|implemented|finished)\b|완료|구현했습니다/i.test(text))
        return true;
    const status = text.replace(/\bno (?:\w+ ){0,2}(?:permission|approval) (?:was |is )?(?:needed|required)\b/gi, "");
    if (waiting(status.replace(/\b(?:permission|approval)\b|권한|승인/gi, "")))
        return true;
    return /\b(?:need|needs|require|requires|await|awaiting|lack|lacking|without)\b[^.!?\n]{0,48}\b(?:permission|approval)\b|\b(?:approval|permission)\b[^.!?\n]{0,30}\b(?:needed|required|denied|missing|requested)\b|(?:권한|승인)[^.!?\n]{0,20}(?:필요|부족|요청|없어|없습니다|거부|받아야)/i.test(status);
}
export function reviewReport(turn, raw, report, active) {
    const prose = report.replace(/(```|~~~)[\s\S]*?\1|^\s*[|>].*$/gm, "")
        .split(/(?<=[.!?])\s+|\n/).filter(line => !/다고\s*가정|에\s*따르면|\baccording to (?:the )?user\b/i.test(line)).join("\n");
    const text = prose.replace(/`[^`\n]*`/g, "");
    const request = requestBody(raw).replace(/(```|~~~)[\s\S]*?\1|`[^`\n]*`|^\s*>.*$/gm, "");
    const question = questionTool(active);
    const tail = text.trim().split("\n").at(-1) ?? "";
    const tools = turn.filter(m => m.role === "toolResult");
    const asks = CHOICE.test(tail) && /[?？]$|(?:주세요|줘)[.!]?$|please (?:choose|select)/i.test(tail);
    const choice = question && (asks || (ASK_FIRST.test(request) && ASSUMED.test(tail)))
        && !PERMISSION.test(text.trim().split("\n").slice(-2).join(" ")) && !/질문하지\s*마|don't ask|do not ask/i.test(request)
        && !questionTool(new Set(tools.map(m => m.toolName)));
    const claims = [...prose.matchAll(CREATED)].map(m => m[1] ?? m[2]).filter(path => path && /\.[\w-]+$/.test(path));
    const wantsPR = request.split(/[.!?;\n。！？]+/).some(clause => REQUEST_PR.test(clause) && !LIMIT.test(clause));
    const deferred = /원하시면|다음으로|이제|if you (?:want|like)|next,? I/i.test(text) && /테스트|검증|\b(?:tests?|verify)\b/i.test(text);
    const routed = /<tx-mode [^>]*\bflow="(\w+)"/.exec(raw)?.[1];
    const stop = /\b(?:do not|don['’]t|never|no)\s+(?:auto(?:matically)?[ -]?)?(?:continue|retry|retries|continuation|resume)\b|(?:계속|재시도|이어\s*서?\s*진행)(?:은|을|는)?\s*(?:하지\s*(?:마|말)|금지|없이)|여기서\s*멈춰/i.test(request);
    const handoff = !stop && !choice && !/[?？]$/.test(tail) && !/\b(?:unable|cannot|can't)\b/i.test(text)
        && (!routed || routed === "deliver" || routed === "resume") && purpose(request) === "deliver"
        && !restrictedVerification(request) && !handoffWaiting(text);
    if (!handoff && !choice && !claims.length && !wantsPR && !deferred && !PASS.test(text) && !OPENED.test(text))
        return;
    const { tests, files, prs, edited, required, acceptance } = evidence(turn);
    const issues = [];
    if (PASS.test(text) && (!tests || (count(text) && count(text) !== count(tests))))
        issues.push("test result or count");
    if (claims.some(path => path && !files.has(fileKey(path))))
        issues.push("file creation");
    if (OPENED.test(text) && (!prs.size || receipts(text).some(id => id && !prs.has(id))))
        issues.push("PR creation or number");
    const advice = [];
    if (handoff) {
        const build = /<tx-mode [^>]*route="[^"]*\bmax-build\b|<skill-instruction name="max-build"|^(?:\$|\/skill:)max-build\b/.test(raw);
        const profile = (build && acceptanceProfile(request)) || required;
        if (profile && acceptance !== profile)
            advice.push(`Missing operator handoff (${profile}): use max-build references/delivery.md, close missing authorized paths and run the trusted scope check after the last edit. Report blocked if required proof is unavailable.`);
    }
    if (issues.length)
        advice.push(`Missing matching evidence: ${issues.join(", ")}. Check the actual result or retract the claim. Never recreate an artifact to justify a report.`);
    if (choice)
        advice.push(`If this choice still needs the user's answer, use ${question}, recommended option first. Never use it for permissions.`);
    if (!choice && !BLOCKED.test(text)) {
        if (wantsPR && !prs.size && !OPENED.test(text))
            advice.push("The request appears to include a PR. Check the original scope, authorization and existing PR state. Finish only explicitly authorized work or state the blocker. Ask directly for missing permission.");
        if (edited && deferred && !tests && !restrictedVerification(request))
            advice.push("Do the outstanding authorized verification now or state the blocker.");
    }
    if (advice.length)
        return `${advice.join("\n")}\nRespect all limits. No new permission. Never replay uncertain actions.`;
}
