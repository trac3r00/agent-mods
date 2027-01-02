function sourceKey(url) {
  if (typeof url !== "string" || !/^https:\/\/[^\s/\\]/.test(url) || /[\s\\]/.test(url)) {
    throw new TypeError("Expected an absolute HTTPS URL");
  }
  const parsed = URL.parse(url);
  if (!parsed || parsed.username || parsed.password) throw new TypeError("Invalid source URL");
  if (/^(?:www\.|mobile\.)?(?:x\.com|twitter\.com)$/.test(parsed.hostname)) {
    const id = /^\/[^/]+\/(?:status|article)\/(\d+)(?:\/|$)/i.exec(parsed.pathname)?.[1];
    if (id) return `post:${id}`;
  }
  parsed.hash = "";
  return parsed.href;
}

export function validateSourceUrls(urls) {
  if (!Array.isArray(urls) || !urls.length) throw new TypeError("Empty source queue");
  if (new Set(urls.map(sourceKey)).size !== urls.length) throw new TypeError("Duplicate source");
}

export function collectSources(text) {
  if (typeof text !== "string") throw new TypeError("Invalid source list");
  const rows = [];
  let owner;
  for (const [index, raw] of text.split(/\r?\n/).entries()) {
    const line = raw.trim();
    if (!line || (!owner && !/^(?:##|[-*+]|\d+\.)|\]\(/.test(line))) continue;
    const match = /^(##|-) \[([^\]]+)\]\(([^()]+)\)$/.exec(line);
    if (!match || !match[2].trim()) throw new TypeError(`Invalid source at line ${index + 1}`);
    const [, marker, label, url] = match;
    if (marker === "##") {
      if (rows.at(-1)?.kind === "target") throw new TypeError("Target without readings");
      owner = label.trim();
    }
    if (!owner) throw new TypeError(`Reading without target at line ${index + 1}`);
    rows.push({ owner, kind: marker === "##" ? "target" : "reading", url });
  }
  if (rows.at(-1)?.kind === "target") throw new TypeError("Target without readings");
  validateSourceUrls(rows.map(row => row.url));
  return rows;
}
