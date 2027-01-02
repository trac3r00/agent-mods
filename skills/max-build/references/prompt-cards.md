# 고쳐 쓰는 요청 27가지

[English edition](prompt-cards-en.md)도 같은 번호를 쓴다.

[CHOI의 Threads 모음](https://www.threads.com/@choi.openai/post/DhriN1Hj-of)을
바탕으로 새로 쓴 예시다. 번호는 글 순서가 아니라 본문의 팁 번호다.
`$max-build prompt ask 9번 방식으로 ‘주문 문자가 늦어’를 다듬어 줘`처럼
쓸 수 있다. 번호만 있고 대상이 없으면 대상만 묻는다. `ask`에서는
해당 예시만 골라 요청문을 작성한다. 예시 속 작업을 실행하지 않는다.

## 표현할 말을 찾을 때

1. [전문 용어](https://www.threads.com/@choi.openai/post/Dhrh6cLnfrp) — “카페 예약 화면에서 손님이 겪는 상황을 바꿀 용어부터 골라 줘. 한 줄 뜻과 손님이 볼 예를 짝지어 줘.”
2. [게임 감각](https://www.threads.com/@choi.openai/post/Dhrh6c4lPhm) — “발판을 막 벗어난 뒤 누른 점프와 착지 직전 누른 점프를 구별해 줘. 코요테 타임과 입력 버퍼를 따로 조절하면 각각 뭐가 달라져?”
3. [앱 동작](https://www.threads.com/@choi.openai/post/DhriP7jj7Zj) — “찜은 탭하자마자 표시하되 저장 실패 시 되돌려 줘. 반면 마지막 좌석은 서버 확정 전에 예약 완료로 표시하지 마.”
4. [분야를 건너기](https://www.threads.com/@choi.openai/post/DhriQl0DwPE) — “예약 부도와 늦은 취소를 구별할 기록부터 찾아 줘. 병원의 대기 명단 방식을 카페에 적용할 수 있는 부분과 없는 부분으로 나눠 요청을 다시 써 줘.”
5. [느낌에서 출발](https://www.threads.com/@choi.openai/post/Dhrh92GCUdP) — “장면이 바뀔 때 소리가 뚝 끊겨. 두 소리가 겹치며 넘어가는 것과 잠깐 조용해졌다 시작하는 것의 명칭과 차이를 알려 줘.”
6. [더 깊게](https://www.threads.com/@choi.openai/post/DhriR64j01A) — “상권 보고서 분량은 유지해. 전문가라면 빠뜨리지 않을 변수, 원자료, 비교 방법, 결론을 뒤집을 관찰을 넣어 요청을 다시 써 줘.”

## 일을 맡기기 전에

7. [이해 확인](https://www.threads.com/@choi.openai/post/DhriA3rDtoH) — “누가 무엇을 왜 바꾸려는지 네 말로 짚고, 잘못 이해하면 결과가 달라질 부분만 알려 줘. 아직 만들지 마.”
8. [음성 메모](https://www.threads.com/@choi.openai/post/DhriTPJD2Gw) — “말이 끝난 뒤 목적·이유·미결정을 구분해 줘. 정정한 부분은 마지막 말로 바꾸고 나머지 조건은 남겨 줘.”
9. [증상과 추측](https://www.threads.com/@choi.openai/post/DhriUGUD8mB) — “결제는 됐는데 확인 문자가 오지 않아. 주문부터 수신까지 어디에서 멈췄는지 가를 관찰을 먼저 제시해 줘. 문자 업체 탓이라는 내 짐작도 그다음에 검토해.”
10. [다섯 문장](https://www.threads.com/@choi.openai/post/DhriUxnj603) — “목록을 빨리 열고 싶어. 같은 폰에서 열 번 모두 1초 안이면 돼. 전후 열 번의 기록을 보여 줘. 사진을 늘린 뒤 느려졌어. 화질은 그대로 둬.”
11. [일 단위로 위임](https://www.threads.com/@choi.openai/post/DhriDq_FiG_) — “주문을 옮기고 송장 문자를 쓰는 과정에서 반복되는 일을 찾아 줘. 예시 주문 한 건으로 발송 직전까지 시연하고 실제 발송은 하지 마.”
12. [도전 목표](https://www.threads.com/@choi.openai/post/DhriG6gj6sb) — “100배 빨라지려면 어떤 구조를 버려야 할까? 같은 출력과 오류 복구를 유지하는 안만 남기고 실측과 예상치를 구분해 줘.”
13. [직접 확인](https://www.threads.com/@choi.openai/post/DhriW3ND7iK) — “시험 환경에서 저장한 예약을 다시 열어 번호와 시간을 확인해 줘. 화면·저장값·확인하지 못한 단계를 나눠 줘.”
14. [확신의 근거](https://www.threads.com/@choi.openai/post/DhriXgij6FH) — “추천을 지탱하는 사실과 아직 가정인 부분을 구분해 줘. 어떤 관찰이 나오면 선택을 바꿀 거야?”

## 성능과 디자인을 결정할 때

15. [원인부터](https://www.threads.com/@choi.openai/post/DhriYKkjxqc) — “이미 실패한 두 방법이 공유하는 가정을 먼저 시험해. 재시도로 가리지 말고 처음 값이 틀어지는 지점을 찾아 줘.”
16. [한계 계산](https://www.threads.com/@choi.openai/post/DhriY6SD_TP) — “두 배 더 줄일 수 없는 이유를 전송량과 실측 대역폭으로 설명해 줘. 추정 하한과 실제 시간을 따로 보여 줘.”
17. [난도와 비용](https://www.threads.com/@choi.openai/post/DhriZmqj1js) — “단순 수정과 원인 미상 결함을 나누고, 어디에 추가 검증이 필요한지 설명해 줘. 설정이나 예산은 바꾸지 마.”
18. [서로 다른 시안](https://www.threads.com/@choi.openai/post/DhriaWWD73w) — “빵집 사이트에서 흔히 쓰는 구성을 먼저 짚고, 색만 바꾼 안 대신 상품·동선·이야기 중심의 시안을 같은 내용으로 전환해 보게 해 줘.”
19. [눌러 보는 비교](https://www.threads.com/@choi.openai/post/DhribAZj8Nn) — “같은 날짜와 인원으로 달력형과 목록형 예약 시제품을 써 보게 해 줘. 완료까지 누른 횟수와 실수에서 돌아오는 경로를 비교해 줘.”
20. [거친 아이디어](https://www.threads.com/@choi.openai/post/Dhrh6daHjv1) — “낮에는 찻집, 밤에는 유령 손님. 공포는 취소하고 코미디로. 이 대비를 살리되 결제 방식이 서로 다른 안을 세 개만 줘.”

## 반복 작업을 개선할 때

21. [반복 교정](https://www.threads.com/@choi.openai/post/DhricRpDx9n) — “같은 지적이 반복된 이유를 찾아 구조·타입·자동 검사·테스트 순서로 해결책을 검토해 줘. 과거 오류는 잡고 정상 이웃은 통과하는지 보여 줘.”
22. [낡은 규칙](https://www.threads.com/@choi.openai/post/DhriA4znjEe) — “코드와 어긋나는 주석과 예전 모델용 지침을 근거와 함께 분류해 줘. 외부 제약과 결정 이유는 보존하고 삭제하지 마.”
23. [나만의 스킬](https://www.threads.com/@choi.openai/post/DhriDspDRpO) — “제공한 대화에서 서로 다른 작업에서 반복된 교정만 묶어 줘. 일회성 취향과 구별하고 기존 스킬에 들어갈 변경안만 보여 줘.”
24. [한 단계씩 설명](https://www.threads.com/@choi.openai/post/DhrieUKD6OK) — “결제 버튼부터 영수증까지 같은 주문 하나를 따라가 줘. 그림마다 새 구성요소를 하나만 더하고, 왜 필요한지 쉬운 말과 근거 파일로 알려 줘.”
25. [밤새 맡길 일](https://www.threads.com/@choi.openai/post/DhrifHwDzDz) — “원본을 보존하고 사본 300건의 ID와 필수값을 대조해 줘. 불명확한 건 따로 남겨. 두 번 막히면 이유를 기록하고, 미해결 건이 있으면 완료로 세지 마.”
26. [좋은 부분 고정](https://www.threads.com/@choi.openai/post/DhriKExHhYI) — “눈 속도는 그대로 둬. 나무가 복사한 듯 보여. 실제 숲 사진과 간격·기울기만 비교해서 바뀐 부분을 보여 줘.”
27. [새 모델에서 재평가](https://www.threads.com/@choi.openai/post/DhrigqQj7zR) — “같은 입력과 예산에서 선택 지침만 뺀 경우와 포함한 경우를 비교하도록 설계해 줘. 필수 안전 규칙은 유지하고 실제 설정 변경이나 유료 실행은 하지 마.”

[마지막 글](https://www.threads.com/@choi.openai/post/Dhrihh3D2qW)이 연결한
[pstack](https://github.com/cursor/plugins/tree/main/pstack)의
[reframe](https://github.com/cursor/plugins/blob/main/pstack/skills/reframe/SKILL.md),
[sharpen](https://github.com/cursor/plugins/blob/main/pstack/skills/sharpen/SKILL.md),
[요청 작성법](https://github.com/cursor/plugins/blob/main/pstack/skills/poteto-help/references/prompting.md)을
함께 참고했다. 예시의 수치는 사용자가 정하는 조건이지 기본 목표가 아니다.
