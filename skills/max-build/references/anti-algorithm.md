# Question brief (`$max-build prompt ask <rough idea>`)

Ask the same thing a hundred times and an AI gives nearly the same answer a hundred
times. This mode turns a rough idea into a request that steers away from that answer
where it is wrong, because it carries what only this person and project know. It writes the request.
It does not start the work.

For a repository audit, use [maintenance.md](maintenance.md). For a review
experiment, skill inventory, context reset, feature trace or QA plan, use
[field-notes.md](field-notes.md). Do not run an example, inspect private
history or invoke another skill.

## Choose the output language

Follow the requested output language first. Otherwise use the language of
the user's instruction, not the command, quoted material or technical terms.
For mixed input with no clear preference, use the conversation language.
Write natural phrasing and labels in that language. Preserve identifiers,
literal UI text, numbers, negations and limits on what the agent may do.

For unfamiliar terms, dictation or a tip from CHOI's thread, load only the
relevant card in [English](prompt-cards-en.md) or [Korean](prompt-cards.md).
`tip 9` and `9번` select the same idea, not the output language. A number
in the task such as “9 orders” isn't a tip request. Adapt the idea to the
actual task; never import the example's fictional facts. For other languages
adapt one edition. Read both only if needed for bilingual output or comparison.

## Collect before asking

For a non-code idea, use the supplied material instead of running a repository
probe. If the user can't name the problem, contrast plausible meanings by
what they would see. For “the button feels slow”, does it take time to show
the tap, or to finish saving? Keep the original observation in the rewrite.
Don't silently choose optimistic updates if the request only needs feedback.
Borrow a term from another field only if it changes the request; name where
the analogy breaks. If asked for terminology, include a plain example of each.

1. `node <skill-dir>/scripts/harness.mjs existing "<idea in English words>"` lists
   parts that may already do the job. Open the likely ones. The request then says
   change, replace or delete, and names the file.
2. Read `.harness.json` (goals, avoid, terms), the recent corrections in this
   conversation, and the files the idea names.
3. Write the usual answer: what an assistant would do with the idea as typed. For
   each part of it, find the fact above that makes it wrong here. If no fact beats
   it, the usual answer is right and the request can stay short.

## Fill only what changes the answer

For “deeper”, not “more”, use [Sharpen](judgment.md#2-sharpen-deeper-not-bigger).
Keep the deliverable fixed. Separate a testable **finish condition** from the
**evidence** to return: “all ten opens under one second” versus “show all ten
timings”. Preserve an explicit method or limit. A guessed cause belongs under
assumptions, after the symptom, not in the task as a foregone conclusion.

| Part | Ask yourself | Weak | Strong |
| --- | --- | --- | --- |
| Result | What will someone see or do afterwards? | "improve the login" | "a returning user is in within one tap" |
| Person | Who meets it, where, in what mood? | "users" | "a courier with gloves, one hand, bad signal" |
| Already here | What exists, and does it stay? | nothing | "extend `src/auth/session.ts`, delete the old modal" |
| Only we know | Which fact would surprise a stranger? | "make it secure" | "accounts are shared by a family" |
| Not this | Which usual answer is wrong, and why? | "be creative" | "no wizard: people do this 40 times a day" |
| Reference | What should it resemble, in which respect? | "like Apple" | "the spacing of <URL>, not its colours" |
| Variables | What changes from run to run? | nothing | "empty, 1 and 5,000 rows; Korean names" |
| Proof | What would convince you without reading code? | "test it" | "a recording at 390 px with the network off" |
| Limits | What must not change or happen? | "be careful" | "keep the API; no new dependency; no push" |

For a web page or other visual result the reference decides most. Give one to three
real pages or screenshots, and for each say what to take and what to leave. Open
each one before listing it. Add the widths that matter and the real text to show:
placeholder text gets a placeholder design.

Leave out praise, roles ("you are a senior engineer"), "step by step", and rules
the project files already state. They take room and change little.

## Ask the user

Fill what the files answer. Ask at most three questions, only where two answers lead
to different work, each with your recommended answer first. Ask only independent
questions together: whether reservations need deposits comes before choosing
a refund window. Skip it if the first answer rules it out. See
[Matt Pocock's interview rounds](https://github.com/mattpocock/skills/blob/main/skills/productivity/grilling/SKILL.md).
Unanswered parts go into
the request as `Assumed:` lines, not as facts.

## Output

Return one paste-ready `text` block per requested language, with only the
parts that carry something. If both languages are requested, keep the same
task, acceptance criteria and permissions in each. The labels below are
examples, not mandatory English headings:

```text
<the result, in one or two sentences, in the user's own words where they were exact>

Who meets it: ...
Already here: <path: extend | replace | delete>
Only true here: ...
Not this: <usual answer> because <fact>
Reference: <URL or image: take ..., leave ...>
Has to survive: <variables>
Show me: <proof>
Do not: ...
Assumed: ...
```

After the block(s), briefly explain which usual answer the request rules
out and why, or why the usual answer fits. Omit this for prompt-only requests.
Then stop. The user sends it, or says go.

Check it by reading the block as a stranger. If another project could send it
unchanged, the part that makes it theirs is missing.
