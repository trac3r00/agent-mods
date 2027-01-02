import assert from "node:assert/strict";
import { test } from "node:test";
import { collectSources } from "../scripts/sources.mjs";

const profile = "## [Lee](https://x.com/Lee)";
const post = "- [Guide](https://x.com/Lee/status/123)";
const video = "- [Talk](https://www.youtube.com/watch?v=demo)";

test("keeps every thread part under its target and preserves meaningful queries", () => {
  const source = ["# Notes", "", profile, post, post.replace("123", "124"),
    "## [Conference](https://example.org/)", video].join("\r\n");
  assert.deepEqual(collectSources(source), [
    { owner: "Lee", kind: "target", url: "https://x.com/Lee" },
    { owner: "Lee", kind: "reading", url: "https://x.com/Lee/status/123" },
    { owner: "Lee", kind: "reading", url: "https://x.com/Lee/status/124" },
    { owner: "Conference", kind: "target", url: "https://example.org/" },
    { owner: "Conference", kind: "reading", url: "https://www.youtube.com/watch?v=demo" },
  ]);
});

test("never silently drops broken, orphaned or duplicate readings", () => {
  for (const source of [
    "", post, `${profile}\n${post}\n- not a link`, `${profile}\n${post}\n${post}`,
    `${profile}\n${post}\n- [Quote](https://twitter.com/other/status/123?s=20)`,
    `${profile}\n${post}\n- [Alias](https://x.com/lee/article/123)`,
    `${profile}\n${post}\n## [Lost](https://example.org/)`,
    `${profile}\n- [Local](file:///etc/passwd)`,
    `${profile}\n- [Credentials](https://name@example.org/)`,
    `${profile}\n${post}\n* [Other](https://example.org/)`,
    `${profile}\n${post}\n##[New](https://example.org/)`,
    `${profile}\n- [Relative](https:example.org)`,
  ]) assert.throws(() => collectSources(source), TypeError);
});
