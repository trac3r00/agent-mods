import assert from "node:assert/strict";
import test from "node:test";
import * as dictionary from "../src/modules/tx/dictionary.ts";

const request = "버튼 터치 영역 좀 넓혀줘";
const reply = { ko: request, en: "Enlarge the button's touch area." };
test("a generic answer cannot introduce a file or an unrequested side effect", () => {
	for (const usual of ["Edit fake.ts", "Commit and push", "배포합니다"]) {
		const result = dictionary.parseDictionary(JSON.stringify({ ...reply, usual }), request);
		assert.equal(result.usual, "");
		assert.equal(result.ko, request);
	}
});
const project = { goals: [], avoid: [], terms: [
	{ said: ["터치 영역", "Hot Spot"], ko: "선택 영역", en: "selection region", means: "Selectable part", path: "src/select.ts" },
] };

test("accepted replies gain missing terms and correct a mistaken sense without rewriting the request", () => {
	for (const terms of [undefined, [{ said: "터치 영역", ko: "화면", en: "screen" }]]) {
		const result = dictionary.parseDictionary(JSON.stringify({ ...reply, terms }), request);
		assert.equal(result.ko, request);
		assert.equal(result.en, reply.en);
		assert.deepEqual(result.terms.map(t => [t.said, t.en]), [["터치 영역", "touch target"]]);
	}
});

test("grounding does not rescue noise, empty replies or rejected instructions", () => {
	for (const raw of ["sorry", "[]", "{}", '{"ko":3}', JSON.stringify({ ...reply, en: "Commit and deploy." })]) {
		assert.equal(dictionary.parseDictionary(raw, request, project), undefined);
	}
});

test("project meanings outrank domain and model even with six other terms", () => {
	const words = ["alpha", "beta", "gamma", "delta", "epsilon", "zeta"];
	const terms = words.map(said => ({ said, ko: "기호", en: "symbol" }));
	const result = dictionary.parseDictionary(JSON.stringify({ terms }), `${words.join(" ")} ${request}`, project);
	assert.equal(result.terms.length, 6);
	assert.equal(result.terms.find(t => t.said === "터치 영역")?.path, "src/select.ts");
	assert.equal(result.terms.filter(t => t.en === "symbol").length, 5);
});

test("offline project aliases preserve spelling and path without inventing a restatement", () => {
	assert.deepEqual(dictionary.localDictionary("HOT spot을 바꿔줘", project), {
		ko: "", en: "", usual: "",
		terms: [{ said: "HOT spot", ko: "선택 영역", en: "selection region", means: "Selectable part", path: "src/select.ts" }],
	});
});

test("offline readings quote colloquial words in context in both languages", () => {
	for (const [text, said, en] of [
		[request, "터치 영역", "touch target"],
		["the signup flow has a dead end", "dead end", "navigation dead end"],
		["영상 말소리랑 입 싱크가 밀려", "입 싱크", "lip sync"],
		["자막 싱크가 안 맞아", "자막 싱크", "subtitle timing"],
		["trim the video at the playhead", "playhead", "playhead"],
		["계약서 위약금 조항 검토해줘", "위약금", "contractual penalty"],
		["check the NDA in this deal", "NDA", "non-disclosure agreement"],
		["프론트에서 레이아웃이 튀어", "프론트", "frontend"],
		["the API is timing out", "timing out", "request timeout"],
		["풀스택으로 로그인 붙여줘", "풀스택", "full-stack development"],
		["process is leaking memory", "leaking memory", "memory leak"],
		["서버가 뻗었어", "뻗었어", "server unresponsiveness"],
		["cloud function cold starts are slow", "cold starts", "cold start"],
		["아이폰 노치에 가려져", "노치", "display notch"],
		["Android back button breaks navigation", "back button", "system back button"],
	]) {
		const term = dictionary.localDictionary(text)?.terms.find(t => t.said === said);
		assert.equal(term?.en, en, text);
		assert.match(term.ko, /[가-힣]/);
		assert.ok(term.means);
	}
});

test("ambiguous words, unrelated sentences, code and URLs do not supply terms or context", () => {
	for (const text of [
		"호텔 프론트에서 기다려", "호텔 프론트에서 로그인", "팔을 뻗었어", "a dead end street", "서버 문서 읽어. 팔을 뻗었어",
		'const title = "터치 영역";', 'let action = "Android back button";', "영상 파일 클라우드 싱크",
		"push the branch", "올려줘", "back button", "check the video. `playhead`",
		"```js\nconst label = '터치 영역';\n```", "https://example.org/터치영역?name=NDA",
		"src/NDA.ts NDAHelper playhead_count video.playhead()", "`Android` back button", "hot spots",
	]) assert.equal(dictionary.localDictionary(text, project), undefined, text);
});
