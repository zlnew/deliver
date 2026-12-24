/** The files the made-up agents hand in, and the fingerprint the mock binds them with. */
export interface FileInput {
  /** The whole text. Null for a file that is not text: then only its size is known here. */
  text: string | null;
  size?: number;
  media: string;
  /** What the agent says it did. The contract has it as `summary` of the submission. */
  summary: string;
}

const K = Uint32Array.from({ length: 64 }, (_, i) => fraction(prime(i), 3));
const START = Array.from({ length: 8 }, (_, i) => fraction(prime(i), 2));
function prime(index: number): number {
  let n = 1;
  for (let found = -1; found < index;) {
    n += 1;
    let whole = true;
    for (let d = 2; d * d <= n; d += 1) if (n % d === 0) whole = false;
    if (whole) found += 1;
  }
  return n;
}
/** First 32 bits of the fraction of a square or cube root. The doubles have enough bits for it. */
function fraction(n: number, root: 2 | 3): number {
  const r = root === 2 ? Math.sqrt(n) : Math.cbrt(n);
  return ((r - Math.floor(r)) * 2 ** 32) >>> 0;
}
/** SHA-256. The seed needs an answer at once and Web Crypto only gives a promise. Every file that
 *  is read is checked again with Web Crypto, so a mistake here would show as a mismatch. */
export function sha256(text: string): string {
  const data = new TextEncoder().encode(text);
  const padded = new Uint8Array(((data.length + 72) >> 6) << 6);
  padded.set(data);
  padded[data.length] = 0x80;
  const view = new DataView(padded.buffer);
  view.setUint32(padded.length - 4, data.length * 8);
  const h = Uint32Array.from(START);
  const w = new Uint32Array(64);
  const turn = (x: number, n: number): number => (x >>> n) | (x << (32 - n));
  const at = (list: Uint32Array, i: number): number => list[i] ?? 0;
  for (let block = 0; block < padded.length; block += 64) {
    for (let i = 0; i < 16; i += 1) w[i] = view.getUint32(block + i * 4);
    for (let i = 16; i < 64; i += 1) {
      const x = at(w, i - 15);
      const y = at(w, i - 2);
      w[i] = at(w, i - 16) + (turn(x, 7) ^ turn(x, 18) ^ (x >>> 3)) + at(w, i - 7) + (turn(y, 17) ^ turn(y, 19) ^ (y >>> 10));
    }
    let [a = 0, b = 0, c = 0, d = 0, e = 0, f = 0, g = 0, z = 0] = h;
    for (let i = 0; i < 64; i += 1) {
      const one = (z + (turn(e, 6) ^ turn(e, 11) ^ turn(e, 25)) + ((e & f) ^ (~e & g)) + at(K, i) + at(w, i)) | 0;
      const two = ((turn(a, 2) ^ turn(a, 13) ^ turn(a, 22)) + ((a & b) ^ (a & c) ^ (b & c))) | 0;
      [z, g, f, e, d, c, b, a] = [g, f, e, (d + one) | 0, c, b, a, (one + two) | 0];
    }
    [a, b, c, d, e, f, g, z].forEach((v, i) => { h[i] = at(h, i) + v; });
  }
  return [...h].map((v) => v.toString(16).padStart(8, '0')).join('');
}
/** The same with Web Crypto, which browsers only offer on https and localhost. */
export async function fingerprint(text: string): Promise<string> {
  if (!globalThis.crypto?.subtle) return sha256(text);
  const bytes = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
  return [...new Uint8Array(bytes)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

const MEDIA: Record<string, string> = {
  json: 'application/json', ts: 'text/typescript', csv: 'text/csv', md: 'text/markdown', txt: 'text/plain', pdf: 'application/pdf',
  xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
};
const SIZE: Record<string, number> = { pdf: 184_320, xlsx: 48_213, docx: 27_904 };

function largeRefunds(): string {
  const regions = ['North', 'South', 'East', 'West'];
  const rows = Array.from({ length: 4119 }, (_, i) => {
    const amount = 500 + ((i * 7919) % 94_000) / 100;
    return `ORDER-${100_001 + i},2026-12-${String(1 + (i % 22)).padStart(2, '0')},${regions[i % 4]},${amount.toFixed(2)},${i % 9 ? 'card' : 'bank transfer'},${amount > 1300 ? 'ask a person first' : 'pay out'}`;
  });
  return `${['order,day,region,amount,paid with,next step', ...rows].join('\n')}\n`;
}

const FILES: Record<string, { text?: () => string; summary: string }> = {
  'refund-limits.json': {
    summary: 'I wrote down the refund limit of every region. The limit counts per item, as the spec said when I started.',
    text: () => `${JSON.stringify({
      version: 1, currency: 'EUR', countsPer: 'item',
      regions: [
        { name: 'North', limit: 1200, askAbove: 900, vouchers: false }, { name: 'South', limit: 950, askAbove: 700, vouchers: true },
        { name: 'East', limit: 1100, askAbove: 850, vouchers: false }, { name: 'West', limit: 1300, askAbove: null, vouchers: true },
      ],
    }, null, 2)}\n`,
  },
  'refund-limit-rule.ts': {
    summary: 'I added the rule that stops a refund above the regional limit. I also covered refunds that are paid in several parts.',
    text: () => `// Stops a refund that is above the limit of its region.
interface Refund {
  order: string;
  region: string;
  amount: number;
  paidBefore: number;
}

const limits: Record<string, number> = {
  North: 1200,
  South: 950,
  East: 1100,
  West: 1300,
};

/** Says if the money may go back to the customer. */
export function mayRefund(refund: Refund): boolean {
  const limit = limits[refund.region];
  if (limit === undefined) return false;
  // Refunds in several parts count together.
  return refund.amount <= limit;
}

export function explain(refund: Refund): string {
  if (mayRefund(refund)) return "The refund is within the limit.";
  return \`The refund for \${refund.order} is above the limit of \${refund.region}. A person has to decide.\`;
}
`,
  },
  'large-refunds.csv': { summary: 'I listed all refunds of 500 or more for December and marked the ones that a person has to see first.', text: largeRefunds },
  'partial-refunds.md': {
    summary: 'I wrote a short explanation of partial refunds for the help pages. I was not sure about the last example.',
    text: () => `# Partial refunds

A customer can get a part of the money back, for example for one item of an order.

## What counts

- The limit counts for the whole order, not for each item.
- Every part counts from the day it is paid out.
- The money goes back to the card or account the customer paid with.

## Examples

1. An order of 300 with one broken item of 40: pay back 40.
2. An order of 2,000 with two parts of 700: the second part is above the limit, so a person decides.
3. An order that was paid with a voucher: pay back "in the same way", so with a new voucher.
`,
  },
  'midnight-cutoff.txt': {
    summary: 'I prepared the daily cutoff, but I need to know which midnight you mean. I used the local time of the shop for now.',
    text: () => 'Daily cutoff\n\nA day ends at 00:00 in the local time of the shop.\nOrders after that count for the next day.\n\nOpen question: local time or London time?\n',
  },
  'refund-wording.md': {
    summary: 'I rewrote the refund message in plain words, and I kept the promise of ten working days.',
    text: () => `# Your refund

We have sent your money back.

- Amount: the full price of the items you returned
- Where: the card you paid with
- When: within 10 working days

Did something go wrong? Reply to this message, and a person will help you.
`,
  },
  'card-network-receipts.checked.final.version-12.xlsx': { summary: 'I attached the receipts of the card network to each payout. After the check I corrected two dates.' },
  'policy-notes.pdf': { summary: 'I made the notes about the refund policy ready to publish.' },
  'disputed-refunds.xlsx': { summary: 'I moved all disputed refunds to their own list. Two test orders do not follow the limit.' },
  'refund-letters.docx': { summary: 'I wrote the three refund letters and used the wording you approved.' },
  'payment-codes.csv': { summary: 'I imported the payment codes of three card networks.', text: () => 'code,meaning\n10.4,Paid by somebody else\n12.6,Paid twice\n13.1,Goods did not arrive\n' },
  'partial-refund-totals.xlsx': { summary: 'I counted all partial refunds again and corrected the totals.' },
  'comparisons.md': {
    summary: 'I checked all comparisons in the launch guide and added a source to each one.',
    text: () => '# Comparisons\n\n- Setup takes 5 minutes, half as long as before. Source: our own test, November 2026.\n- Works on 9 of 10 phones in use. Source: store numbers, October 2026.\n',
  },
};

/** `edition` 1 is an earlier state of the same file. */
export function fileFor(uri: string, about: string, edition = 2): FileInput {
  const name = uri.split('/').at(-1) ?? '';
  const ending = name.split('.').at(-1) ?? '';
  const known = FILES[name];
  const media = MEDIA[ending] ?? 'application/octet-stream';
  const summary = known?.summary ?? `I finished “${about}”.`;
  if (ending in SIZE) return { text: null, size: (SIZE[ending] ?? 0) + about.length * 131 + edition * 57, media, summary };
  const text = known?.text?.() ?? `${about}\n\nThis is what I made for the task. It follows the approved spec.\n`;
  return { text: edition === 1 ? text.replace(/\n[^\n]*\n$/, '\n') : text, media, summary };
}
