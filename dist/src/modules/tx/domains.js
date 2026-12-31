const ui = /화면|버튼|카드|메뉴|레이아웃|스크롤|페이지|\b(?:ui|screen|button|card|layout|page|scroll)\b/i;
const ux = /사용자|가입|결제|온보딩|화면|\b(?:ux|signup|checkout|onboarding|navigation|user flow)\b/i;
const video = /영상|동영상|비디오|클립|타임라인|자막|\b(?:video|clip|footage|timeline|subtitle[s]?)\b/i;
const legal = /계약|약관|조항|법률|법무|소송|\b(?:legal|contract|agreement|deal|clause|lawsuit)\b/i;
const web = /개발|화면|웹|브라우저|레이아웃|컴포넌트|로그인|렌더|백엔드|프론트엔드|\b(?:web|app|react|css|browser|component|api|frontend|backend|login|developer)\b/i;
const api = /서버|요청|응답|백엔드|엔드포인트|\b(?:api|request|endpoint|backend|server)\b/i;
const system = /프로세스|메모리|시스템|스레드|\b(?:system|process|thread|heap|ram)\b/i;
const cloud = /클라우드|람다|서버리스|인스턴스|\b(?:cloud|aws|lambda|serverless|instance[s]?|azure|gcp)\b/i;
const ios = /아이폰|아이패드|\b(?:ios|iphone|ipad|swiftui)\b/i;
const android = /안드로이드|안드(?=\s)|갤럭시|\bandroid\b/i;
const rules = [
    [/터치 ?영역|탭 ?영역|tap area|touch area|tap target/, "터치 대상 영역", "touch target", "Area that responds to a tap"],
    [/안쪽 ?여백|내부 ?여백|inner spacing/, "내부 여백", "padding", "Space between content and its container edge", ui],
    [/바깥 ?여백|외부 ?여백|outer spacing/, "외부 여백", "margin", "Space outside an element's border", ui],
    [/모서리 ?둥글게|rounded corners/, "모서리 반경", "corner radius", "Rounding at the corners of an element", ui],
    [/버벅(?:거려|거림|임|여|이는)?|janky|stutter[s]?/, "화면 끊김", "visual jank", "Uneven visual updates", ui],
    [/동선|user journey/, "사용자 흐름", "user flow", "Steps a person follows through the interface", ux],
    [/막다른 길|dead end/, "탐색 막힘", "navigation dead end", "Point where the user has no clear next step", ux],
    [/이탈률|drop[- ]off rate/, "이탈률", "drop-off rate", "Share of users leaving a flow before completion", ux],
    [/입 ?싱크|립 ?싱크|lip[- ]sync/, "입 모양과 음성 동기화", "lip sync", "Alignment of speech and visible mouth movement", video],
    [/자막 ?싱크|subtitle sync/, "자막 표시 시점", "subtitle timing", "Timing of captions relative to the footage"],
    [/(?:음성|오디오|소리) ?싱크|audio sync/, "음영상 동기화", "audio-video sync", "Timing alignment of sound and picture", video],
    [/재생 ?헤드|playhead/, "재생 위치 표시자", "playhead", "Marker for the current timeline position", video],
    [/컷 ?편집|rough cut/, "장면 편집", "cut editing", "Selecting and arranging segments of footage", video],
    [/점프 ?컷|jump cut/, "점프 컷", "jump cut", "Visible jump between similar shots", video],
    [/화면비|가로세로비|aspect ratio/, "화면 종횡비", "aspect ratio", "Ratio of frame width to height", video],
    [/누끼|cut out the background/, "배경 분리", "background removal", "Separation of the subject from its background", video],
    [/위약금|penalty clause/, "위약금", "contractual penalty", "Agreed amount associated with a breach", legal],
    [/독소 ?조항|poison pill clause/, "불리할 수 있는 조항", "potentially adverse clause", "Term of concern, not a finding of invalidity", legal],
    [/면책 ?조항|exclusion clause/, "면책 조항", "exclusion of liability", "Provision addressing exceptions to liability", legal],
    [/비밀 ?유지 ?계약|nda/, "비밀 유지 계약", "non-disclosure agreement", "Agreement about keeping information confidential", legal],
    [/손해 ?배상|damages/, "손해 배상", "damages", "Compensation sought for harm or loss", legal],
    [/프론트엔드|front[- ]?end/, "프론트엔드", "frontend", "User-facing part of an application", web],
    [/프론트/, "프론트엔드", "frontend", "User-facing part of an application", /레이아웃|렌더|백엔드|백단|컴포넌트|\b(?:react|css|api|backend)\b/i],
    [/백엔드|백단|서버단|back[- ]?end/, "백엔드", "backend", "Server-side part of an application", web],
    [/풀 ?스택|full[- ]?stack/, "프론트엔드와 백엔드 개발", "full-stack development", "Work spanning both client and server", web],
    [/리렌더링|리렌더|re[- ]render[s]?/, "재렌더링", "re-render", "Rendering a component again", web],
    [/레이아웃이? 튀어|layout shift/, "레이아웃 이동", "layout shift", "Unexpected movement of visible elements", web],
    [/타임 ?아웃|timing out|times? out/, "요청 시간 초과", "request timeout", "Request exceeding its time limit", api],
    [/호출 ?제한|rate limit(?:ing)?/, "요청 빈도 제한", "rate limiting", "Bound on request frequency", api],
    [/메모리 ?(?:누수|릭)|leaking memory|memory leak/, "메모리 누수", "memory leak", "Memory retained after it is no longer needed", system],
    [/데드락|deadlock/, "교착 상태", "deadlock", "Tasks blocked waiting for each other", system],
    [/뻗(?:었어|었다|음|어)|먹통|unresponsive/, "서버 무응답", "server unresponsiveness", "Server appears not to respond; cause unknown", /서버|\bserver\b/i],
    [/로드 ?밸런싱|load balancing/, "부하 분산", "load balancing", "Distribution of work among servers", api],
    [/콜드 ?스타트|cold starts?/, "초기 기동", "cold start", "Startup of a fresh execution environment", cloud],
    [/오토 ?스케일링|auto[- ]?scaling/, "자동 규모 조절", "autoscaling", "Automatic adjustment of compute capacity", cloud],
    [/노치|notch/, "화면 상단 절개부", "display notch", "Cutout along the display edge", ios],
    [/세이프 ?에어리어|안전 ?영역|safe area/, "안전 영역", "safe area", "Layout region clear of system obstructions", ios],
    [/홈 ?바|home bar/, "홈 표시기", "home indicator", "Gesture bar at the bottom of the display", ios],
    [/뒤로 ?가기 ?버튼|뒤로 ?가기|뒤로 ?버튼|back button/, "시스템 뒤로 가기", "system back button", "Android back navigation control", android],
    [/강제 ?종료|강종|force close/, "앱 강제 종료", "forced app closure", "App termination without assuming a cause", android],
    [/응답 ?없음|anr/, "앱 응답 없음", "application not responding", "Android app unresponsiveness", android],
];
function phrase(source) {
    return new RegExp(`(?<![\\p{L}\\p{N}_$@/-])(?:${source})(?=(?:에서|으로|부터|까지|하고|이랑|처럼|만|은|는|이|가|을|를|도|에|로|와|과|랑|의)?(?![\\p{L}\\p{N}_/-]))`, "iu");
}
const vocabulary = rules.map(([pattern, ko, en, means, context]) => ({ pattern: phrase(pattern.source), ko, en, means, context }));
const literal = /```[\s\S]*?(?:```|$)|`[^`\n]*`|\b(?:const|let|var)\s+\w+\s*=[^\n]*|(?:https?:\/\/|www\.)\S+|(?<!\S)\S*[/.][\w가-힣-]+\S*|\b\w+\([^)\n]*\)/giu;
export function groundedTerms(request, project, cap) {
    const prose = request.replace(literal, "\n");
    const terms = [];
    for (const { said, ko, en, means, path } of project.terms) {
        const names = [...said, ko, en].filter(Boolean).map(name => name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"));
        const word = names.length && phrase(names.join("|")).exec(prose)?.[0];
        if (word && !terms.some(t => t.said.toLowerCase() === word.toLowerCase()))
            terms.push({ said: word, ko, en, means, ...(path ? { path } : {}) });
        if (terms.length === cap)
            return terms;
    }
    for (const sentence of prose.split(/[.!?;\n。！？]+/)) {
        for (const { pattern, ko, en, means, context } of vocabulary) {
            if (context && !context.test(sentence))
                continue;
            const said = pattern.exec(sentence)?.[0];
            if (!said || terms.some(t => t.en === en || t.said.toLowerCase().includes(said.toLowerCase())))
                continue;
            terms.push({ said, ko, en, means });
            if (terms.length === cap)
                return terms;
        }
    }
    return terms;
}
