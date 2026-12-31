# ELI5

Vendored from [DreambigOu/ELI5](https://github.com/DreambigOu/ELI5),
`skills/eli5/SKILL.md` on the `main` branch, retrieved October 19, 2026.

The upstream instructions are unchanged. The frontmatter description is shortened
to keep this plugin's skill listing small. The upstream MIT license is
retained in [LICENSE](LICENSE).

## Use it

In Claude Code, type `/mods:eli5 <topic> for <audience>`, or just ask.
Name the topic and the audience (an age, grade, role or family member). The
procedure is in [SKILL.md](SKILL.md). It explains; it does not debug the code or
error for you.

## Maintain it

- Today this copy is maintained in the
  [agent-mods](https://github.com/trac3r00/agent-mods) repository, as part of the Claude Code plugin (`claude/skills/`). OmO ships its own copy in `skills/eli5/` of that repository.
- The folder is self-contained: keep `SKILL.md`, this file and `LICENSE` together.
- To take a newer upstream version, review the upstream change, keep the license,
  keep the description short and record the new retrieval date above. Port it
  to the other copy separately.
- From `claude/`, `npm run validate` checks the plugin.
