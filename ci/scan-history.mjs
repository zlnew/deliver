import { createInterface } from "node:readline";

const privateKey = /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----/i;
const apiKey = /(?<![A-Za-z0-9])sk-[A-Za-z0-9_-]{20,}/;
const credential = /(?:AKIA|ASIA)[A-Z0-9]{16}|gh[pousr]_[\w]{20,}|github_pat_[\w]{20,}|AIza[\w-]{35}|xox[baprscdeo]-[\w-]{12,}|\bbearer\s+[\w.+/=-]{16,}|\beyJ[\w-]+\.[\w-]+\.[\w-]+/i;

function highEntropy(line) {
  const assignment = /\b([\w-]{0,64}(?:key|secret|token|password)[\w-]{0,24})["']?\s*[:=]\s*(["']?)([a-z\d.!+#$%/@_~^&*?=-]{16,})(?=[\s"'`,;}]|$)/gi;
  for (const [, name, quote, value] of line.matchAll(assignment)) {
    // Product IDs, query separators and unquoted property access aren't random key material.
    if (/^task_?key$/i.test(name) && /^TASK-[\w-]+$/.test(value)) continue;
    if (/^spec_?key$/i.test(name) && /^SPEC-\d+(?:&(?:\w+=\d+|cursor=c%2F\d+))+$/.test(value)) continue;
    if (!quote && /^(?:machineAcKeys|relatedEntityKeys|specKey|acKey)$/.test(name) && /^[a-z_]\w*(?:\.[a-z_]\w*)+$/i.test(value)) continue;
    // The address of a page, such as shop/plan/SPEC-001.
    if (name === 'key' && /^[a-z][a-z-]{0,20}\/(?:plan|task)\/(?:SPEC|TASK)-\d{3,6}$/.test(value)) continue;
    if (name === 'TOKEN_FILE' && ['$HOME/.config/deliver/env', '$HOME/.config/novalit/env'].includes(value)) continue;
    if (!quote && /^(?:task_key|key|idempotencyKey)$/.test(name) &&
        /^[a-z_]\w*(?:\.[a-z_]\w*)+(?:\?\?\w+)?$/i.test(value)) continue;
    const counts = new Map();
    for (const c of value) counts.set(c, (counts.get(c) ?? 0) + 1);
    let bits = 0;
    for (const n of counts.values()) bits -= n / value.length * Math.log2(n / value.length);
    if (bits >= 3.5) return true;
  }
  return false;
}

for await (const line of createInterface({ input: process.stdin })) {
  if (privateKey.test(line) || apiKey.test(line) || credential.test(line) || highEntropy(line)) {
    process.exitCode = 1;
  }
}
if (process.exitCode) console.error('secret finding in history');
