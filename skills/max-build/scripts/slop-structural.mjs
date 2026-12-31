export const ADVICE = {
  "placeholder-name": "name the binding after the value it holds rather than an example variable",
  "self-assignment": "remove the no-op or assign the intended value",
  "type-escape": "validate or narrow the value instead of bypassing the type check",
  "workaround-stacking": "check whether one retry policy can own the failure instead of multiplying attempts",
  "redundant-abstraction": "check whether both forwarding layers are needed, or call the underlying function directly",
  "silent-fallback": "check whether every failure means an empty result; handle expected errors and propagate the rest",
  "unbounded-retry": "check the retry budget; stop on cancellation, a deadline or an attempt limit and surface the failure",
  "duplicate-mechanism": "check whether these functions should share one implementation before their behavior diverges",
};

const STACKED_RETRY = /(?<![\w$.])(retry|withRetry|retryWithBackoff)\s*\(\s*(?:(?:async\s*)?\(\s*\)\s*=>\s*(?:await\s+)?)?\1\s*\(/;
const FORWARD = /^function\s+(\w+)\s*\(\s*(\w+)\s*\)\s*\{\s*return\s+(\w+)\s*\(\s*\2\s*\)\s*;?\s*\}(?=\n|$)/;
const ARROW = /^const\s+(\w+)\s*=\s*(?:\(\s*(\w+)\s*\)|(\w+))\s*=>\s*(\w+)\s*\(\s*\2\3\s*\)\s*;$/;
const TRY_CALL = String.raw`try\s*\{\s*return\s+await\s+[\w$.]+\s*\([^(){};]*\)\s*;?\s*\}\s*catch\s*(?:\(\s*\w+\s*\)\s*)?\{\s*`;
const SILENT = new RegExp(String.raw`^${TRY_CALL}return\s+(?:false|null|undefined|\[\s*\]|\{\s*\})\s*;?\s*\}`);
const UNBOUNDED = new RegExp(String.raw`^(?:while\s*\(\s*true\s*\)|for\s*\(\s*;\s*;\s*\))\s*\{\s*${TRY_CALL}continue\s*;?\s*\}\s*\}`);
const PIPELINE = /^function\s+(\w+)\s*(\([^(){}]*\)\s*\{\s*const\s+[^;{}]+;\s*const\s+[^;{}]+;\s*return\s+[^;{}]+;\s*\})/;

function windowAt(lines, start) {
  const parts = [];
  for (let i = start; i < lines.length && i < start + 12; i++) {
    const line = lines[i];
    if (line.number !== lines[start].number + i - start || line.code === undefined) break;
    parts.push(line.code.trimEnd());
  }
  return parts.join("\n");
}

export function structuralFindings(added, scan, { path, off }) {
  const typescript = /\.(?:[cm]?ts|tsx)$/i.test(path);
  let span = {};
  const lines = added.map(({ number, text }, i) => {
    if (number !== added[i - 1]?.number + 1) span = {};
    const { literal, commentAt } = scan(text, "//", { regexLiterals: true, span });
    if (text.length > 500) return { number, text, tokens: "" };
    const code = commentAt < 0 && !literal.includes(1) ? text : undefined;
    const tokens = code ?? text.slice(0, commentAt < 0 ? text.length : commentAt)
      .replace(/./g, (c, i) => literal[i] ? "#" : c);
    return { number, text, code, tokens };
  });
  const out = [];
  const forwards = new Map();
  const pipelines = new Map();
  for (const [i, line] of lines.entries()) {
    const { tokens } = line;
    if (/(?:^|[;{}\s])(?:const|let|var)\s+(?:foo|bar|baz|qux|foobar)\s*[:=;]/.test(tokens)) out.push({ line, kind: "placeholder-name" });
    if (/^\s*([a-zA-Z_$][\w$]*)\s*=\s*\1\s*;/.test(tokens)) out.push({ line, kind: "self-assignment" });
    if (typescript && /(?:=|\breturn\b|\()[^;]*\s+as\s+(?:any(?![\w$])|unknown\s+as\s+[\w$])/.test(tokens)) {
      out.push({ line, kind: "type-escape" });
    }
    if (!line.code) continue;
    if (STACKED_RETRY.test(line.code)) out.push({ line, kind: "workaround-stacking" });
    const start = line.code.search(/\b(try|while|for)\b/);
    if (start >= 0) {
      const attempt = windowAt(lines, i).slice(start);
      if (SILENT.test(attempt)) out.push({ line, kind: "silent-fallback" });
      if (UNBOUNDED.test(attempt)) out.push({ line, kind: "unbounded-retry" });
    }
    if (!/^(function|const)\s/.test(line.code)) continue;
    const source = windowAt(lines, i);
    const forward = FORWARD.exec(source) ?? ARROW.exec(line.code.trimEnd());
    if (forward && forward[1] !== forward.at(-1)) forwards.set(forward[1], { line, target: forward.at(-1) });
    const pipeline = PIPELINE.exec(source);
    if (pipeline) {
      const [, name, body] = pipeline;
      const first = pipelines.get(body);
      if (!first) pipelines.set(body, { name, line });
      else if (first.name !== name) out.push({ line, kind: "duplicate-mechanism", related: first.line.number });
    }
  }
  for (const [name, { line, target }] of forwards) {
    const inner = forwards.get(target);
    if (inner && inner.target !== name) out.push({ line, kind: "redundant-abstraction" });
  }
  return out.filter(({ kind }) => !off.has(kind)).map(({ line, kind, related }) => ({
    path, number: line.number, text: line.text, kind,
    fix: related ? `also line ${related}: ${ADVICE[kind]}` : ADVICE[kind],
  }));
}
