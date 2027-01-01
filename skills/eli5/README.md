# ELI5

Vendored from [DreambigOu/ELI5](https://github.com/DreambigOu/ELI5),
`skills/eli5/SKILL.md` on the `main` branch, retrieved October 19, 2026.

The upstream instructions are unchanged. The frontmatter description is shortened
to meet agent-mods' bundled-skill description limit. The upstream MIT license is
retained in [LICENSE](LICENSE).

## Use it

In OmO, type `$eli5 <topic> for <audience>`, or just ask.
Name the topic and the audience (an age, grade, role or family member). The
procedure is in [SKILL.md](SKILL.md). It explains; it does not debug the code or
error for you.

## Maintain it

- Today this copy is maintained in the
  [agent-mods](https://github.com/trac3r00/agent-mods) repository, as part of the OmO distribution (`skills/`). Claude Code ships its own copy in `claude/skills/eli5/`.
- The folder is self-contained: keep `SKILL.md`, this file and `LICENSE` together.
- To take a newer upstream version, review the upstream change, keep the license,
  keep the description short and record the new retrieval date above. Port it
  to the other copy separately.
- From the repository root, `bun test test/core-skills.test.ts` checks the bundled skills' metadata.
