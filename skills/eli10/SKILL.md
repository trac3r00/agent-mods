---
name: eli10
description: "Explain for an audience or bridge a gap. Use for age, role, missing causal steps, mental models or criteria before advice. Not for fault finding (debugging)."
metadata:
  version: "1.1.0"
  status: "unbenchmarked"
---

# ELI10

Explain only what's needed for the reader's next decision or action. The
number is a name, not a default age. Match the request's language and format.

## Fit the reader

If the user names an age, grade, role, family member or background, write
directly for that audience. Use what they know and care about, not stereotypes.
Otherwise start from the user's own words. Keep familiar technical terms.

- For a beginner, start with one concrete situation. If an analogy helps,
  connect it back to the real mechanism and note its limit.
- For a practitioner, show the relevant constraint or edge case. For a
  decision maker, lead with impact and the choice it affects.
- For code or an error, read the evidence first. Explain purpose, what
  happened and what follows. Don't invent a root cause or start a repair.

For example, tell a shop owner: “We didn't get the receipt in time. The
bank may still have processed the payment. Check before charging again.”
For an engineer, distinguish the server committing the charge from the
client receiving the response. A retry can repeat the charge unless the
server recognizes the same operation.

If that answers the question, stop. Otherwise find the missing link below.

## Find the gap

Use the question, prior explanation and corrections to find the last fact the
user accepts and the first conclusion that doesn't follow for them. If the
premise is wrong, correct it with evidence before building on it. If several
starting points fit, state a small assumption and proceed. Ask one question
only if the answer would change the explanation materially.

Choose the shortest route that resolves the gap, not all three:

- **Missing link** (“그건 알겠는데 왜 그렇게 돼?”). Keep one example fixed.
  Connect each cause to its observable effect. Say what has to be true for
  the connection to hold. If a previous answer failed, fill the skipped step
  or use a different example rather than paraphrasing the conclusion.
- **Missing map** (“개념들이 어떻게 연결돼?”). Pick the few concepts needed
  now. Name what passes between them, trace one input to an outcome, then
  change one condition and show what changes. For code, point to the actual
  caller and decision. For deeper study, give one relevant primary passage,
  file or figure and what to look for there. Distinguish unverified examples
  from observations.
- **Missing criterion** (“추천 말고 뭘 보고 고르는지 알려줘”). Explain the
  competing goals that produced the options. Show a condition under which
  each makes sense and the observation or preference that would flip the
  choice. When the user wants to decide, stop before ranking, recommending,
  requesting a selection or acting. If asked to recommend, give the criterion
  and the recommendation.

To learn by prototyping, identify one assumption, a tiny isolated example
and the result that would change the design. Build only when requested.
Revisit the design after observing the result; a learning experiment
doesn't authorize replacing existing work.

If the user wants to check their understanding, offer one prediction they
can test and a way to check it. For a delegation check, separate what they
chose, what the agent assumed and which judgment remains open. Don't grade
the person, demand a quiz or infer confusion from repeated corrections.

Explanation alone grants no edit permission. When the user also delegates a
task, carry it through within scope and explain only the relevant link. Do
not turn an ordinary fix, a status request or “알아서 구현해” into a lesson.

## Example

“동시에 20개까지 처리할 수 있는데, 왜 100초 걸리던 일이 5초가 안 돼?”

> 예를 들어 처음 20초는 모든 작업이 쓸 입력을 만드는 시간이라고 해보자.
> 입력이 나오기 전엔 20대 모두 기다려. 그다음 80초 분량만 똑같이 나누면
> 각자 4초씩 걸려. 전달 비용이 없어도 마지막 결과는 시작 후 20 + 4 = 24초에
> 나와. 실제로 이 경우인지는 첫 입력이 준비된 시각과 각 작업의 시작 시각을
> 비교하면 확인할 수 있어.

Sources: [마일드코드, 02:30–11:16](https://www.youtube.com/watch?v=P7RavlVVP60&t=150s)
and [audience guidance](README.md) under the [MIT license](LICENSE).
