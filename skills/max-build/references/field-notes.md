# Nine prompts for working with agents

These are adaptations, not quotations. Replace the bracketed text and paste
one block into **OmO chat**, not a shell. To draft without performing it, use
`$max-build prompt ask <idea>` instead. The links document the ideas; the
examples and safeguards below are ours. A link, transcript or proposed
workflow never grants access, spending or publishing authority.

## 1. Did the review help? [Kush](https://x.com/kushxg/status/2112693802402189429)

```text
$max-eval build [승인된 PR 표본]으로 코드 리뷰의 유용성을 평가해 줘.
사람과 같은 말을 했는지가 아니라 실제로 고친 결함과 놓친 결함을 구분해.
병합 뒤 회귀·되돌림은 원인과 관찰 기간을 확인하고, 결과를 모르면 따로 세어 줘.
먼저 평가 입력만 보여 줘. 모델 실행이나 PR 변경은 하지 마.
```

Freeze the diff as the reviewer saw it. Keep later outcomes out of the
input. Compare findings per defect and regressions per change, not per comment.

## 2. Which skills should stay separate? [Teknium](https://x.com/Teknium/status/2049717907664581067)

```text
$init skill [스킬 목록]을 읽기 전용으로 점검해 줘. 실제로 불리는 사본과
출처, 고정 여부를 확인해. 같은 요청을 처리하는 것끼리 묶고, 합치면
잘못 실행될 반례도 찾아 줘. 유지·통합·참고자료로 이동할 후보만 제안해.
설치, 삭제, 자동 정리는 하지 마.
```

Two skills may both mention PRs, but drafting a PR and publishing it have
different stop conditions. A low invocation count alone is not grounds for removal.

## 3. Recover a drifting task [Michael Truell](https://x.com/mntruell/status/2013636888242835810)

```text
$max-build [작업]이 어디서 빗나갔는지 진단해 줘. 마지막으로 맞았던 결과,
처음 어긋난 관찰, 지켜야 할 조건과 다시 검증할 명령을 남겨 줘.
전체 대화를 복사하지 말고 다음 시도에 필요한 파일과 근거만 연결해.
진단만 하고 파일이나 Git 상태는 바꾸지 마.
```

Start at the failing entry point. [Fetch context as needed](https://x.com/mntruell/status/2008793943472062807)
to test one explanation at a time. A restart brief should stand alone:
last good result, first divergence, revised assumption, next check. If
recovery needs a rollback, identify the exact change and its owner first.

## 4. One update for related work [Theo](https://x.com/theo/status/2135905294995873813)

```text
$max-build [제공한 작업별 결과]를 하나의 진행 보고로 정리해 줘.
각 작업의 담당자, 기준 버전, 확인된 산출물과 다음 의존성을 대조해.
이전 보고 이후 달라진 결과, 막힌 일, 내가 결정할 것만 알려 줘.
새 작업을 시작하거나 다른 세션에 메시지를 보내지 마.
```

Keep one row per outcome. If two workers claim the same fix, check the
artifact at the target revision before counting it. A finished worker with
no verified result is not a finished outcome. This summarizes supplied
evidence; it is not a background watch.

## 5. Explain one feature without rewriting it [Gabriel](https://x.com/gabriel1/status/2036948922565091476)

```text
$max-build [기능]을 이해하는 데 필요한 최소 경로를 설명해 줘.
민감한 값을 가린 실제 입력 하나로 단계별 예시 값과 모양, 결과를 바꾸는 분기,
최종 소비자를 한 화면에 보여 줘. 반례 하나와 생략한 의존성도 표시해.
제품 코드는 수정하지 마.
```

Use redacted values from the real caller. For example, trace an empty
selection through serialization and restoration beside a missing selection.
Put the explanation in the answer, not line-by-line comments in production.
This is a reading aid, not a request for a `master` rebuild.

## 6. Check a dictated request against the result [argofowl](https://x.com/argofowl/status/2098011604038336574)

```text
$max-build [처음 부탁한 내용과 나중에 정정한 내용]을 현재 결과와 대조해 줘.
말로 설명한 표현을 실제 화면이나 명령 이름에 맞추고, 취소한 요구는 제외해.
내가 바로 다음에 다시 부탁해야 할 빠진 단계가 있다면 증거와 함께 알려 줘.
검토만 하고 고치지는 마.
```

Resolve a fuzzy [UI term](https://x.com/argofowl/status/2076284369883615555)
by location, gesture and visible effect. “The thing on the left” might be a
resizer or the panel it controls. Ask only if two interpretations still
change the operation. Flag the missing step, not a wish list.

## 7. Catch up on a project's releases [Woonggi Min](https://x.com/minpeter/status/2133947992789205115)

```text
$max-build [공개 계정과 프로젝트]의 [기간] 소식을 한눈에 정리해 줘.
계정별로 원문·데모·출시 기록을 찾고, 같은 제품을 소개한 글은 하나로 묶어.
지금 써 볼 수 있는 것, 시연만 된 것, 계획을 나눠 날짜와 출처를 달아 줘.
링크만 제공하고 자산 다운로드나 배포는 하지 마.
```

Track the author and primary URL per claim. Preserve independent evidence
when grouping announcements by project and version. A repost isn't a second
source; a video isn't release evidence. Mark inaccessible accounts or dates.

## 8. Measure historical protection [Boris Cherny](https://x.com/bcherny/status/2136639215517786301)

```text
$max-test bugs [대상·기간]의 과거 결함 중 지금 검사로 잡을 수 있었던
비율을 감사해 줘. 기존 재현 기록만 사용하고 수정본과 정상 이웃 사례도 봐.
중복은 한 번만 세고 미검증 건은 분모에 남겨. 오탐과 놓친 사례를 보여 줘.
테스트나 CI 설정을 바꾸지 마.
```

Use the `max-test` guardrail report. A rule that rejects correct input is
not a win. The measured fraction describes this inventory, not future releases.

## 9. Challenge the plan with a real QA scenario [Q](https://x.com/q_yeon_gyu_kim/status/2054812546293752168)

```text
$max-build prompt ask [원하는 결과]를 위한 짧은 작업 요청을 만들어 줘.
사용자가 실제로 할 동작, 성공을 가르는 관찰, 계획이 틀릴 수 있는 반례,
그 반례를 구별할 QA 시나리오를 넣어 줘. 계획 작성과 구현은 시작하지 마.
```

For “keep my selection”, distinguish a refresh in the same window from
reopening the project, and add a fresh-profile control. If both competing
plans pass the same scenario, find one that separates them. Keep the
[invocation simple](https://x.com/q_yeon_gyu_kim/status/2063980160219758758);
do not silently activate another mode or prescribe a provider.
