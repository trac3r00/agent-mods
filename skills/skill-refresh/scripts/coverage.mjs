import { validateSourceUrls } from "./sources.mjs";

export function assessCoverage(queue, receipts) {
  validateSourceUrls(queue);
  if (!Array.isArray(receipts)) throw new TypeError("Expected a receipts array");
  const queued = new Set(queue);
  const statuses = new Map();
  for (const receipt of receipts) {
    if (!receipt || typeof receipt !== "object" || Array.isArray(receipt) ||
        typeof receipt.url !== "string" || !queued.has(receipt.url) ||
        !["read", "blocked", "partial"].includes(receipt.status) ||
        typeof receipt.note !== "string" || !receipt.note.trim() || statuses.has(receipt.url)) {
      throw new TypeError("Invalid, unknown or repeated receipt");
    }
    statuses.set(receipt.url, receipt.status);
  }

  const missing = [];
  const blocked = [];
  const partial = [];
  let read = 0;
  for (const url of queue) {
    const status = statuses.get(url);
    if (status === "read") read++;
    else if (status === "blocked") blocked.push(url);
    else if (status === "partial") partial.push(url);
    else missing.push(url);
  }

  return { complete: read === queue.length, read, total: queue.length, missing, blocked, partial };
}
