# ELI10

The audience guidance adapts [DreambigOu/ELI5](https://github.com/DreambigOu/ELI5),
`skills/eli5/SKILL.md` on the `main` branch, retrieved October 19, 2026.

The upstream MIT license is retained in [LICENSE](LICENSE). The missing-step
and decision guidance draws on [마일드코드](https://www.youtube.com/watch?v=P7RavlVVP60).

## Use it

In OmO, type `$eli10 <topic>`, `/skill:eli10 <topic>`, or just ask.
Optionally name an audience or say where the explanation lost you. The
procedure is in [SKILL.md](SKILL.md). It explains; it does not debug the code or
error for you.

## Maintain it

- Today this copy is maintained in the
  [agent-mods](https://github.com/trac3r00/agent-mods) repository, as part of the OmO distribution (`skills/`). Claude Code ships its own copy in `claude/skills/eli10/`.
- The folder is self-contained: keep `SKILL.md`, this file and `LICENSE` together.
- To take a newer upstream version, review the upstream change, keep the license,
  keep the description short and record the new retrieval date above. Port it
  to the other copy separately.
- From the repository root, `bun test test/core-skills.test.ts` checks the bundled skills' metadata.
