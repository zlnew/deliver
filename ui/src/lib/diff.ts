/** Word by word difference of two texts. */
export interface Part {
  text: string;
  kind: 'same' | 'new' | 'gone';
}
const wordsIn = (s: string): string[] => s.match(/\s+|[\p{L}\p{N}’'-]+(?:,\d+)*|./gsu) ?? [];
const real = (s: string): Set<string> => new Set(wordsIn(s.toLowerCase()).filter((w) => /[\p{L}\p{N}]/u.test(w)));
function share(a: string, b: string): number {
  const [x, y] = [real(a), real(b)];
  return [...x].filter((w) => y.has(w)).length / Math.max(1, x.size, y.size);
}
/** For each line of now its own line of before, the best pairs first. Null means the line is new. */
export function pairLines(now: string[], before: string[]): (string | null)[] {
  const out: (string | null)[] = now.map(() => null);
  const free = new Set(before.keys());
  // Lines that did not change need no search. With what is left, two long plans are quick to compare.
  now.forEach((line, i) => {
    const same = [...free].find((j) => before[j] === line);
    if (same !== undefined && free.delete(same)) out[i] = line;
  });
  if (now.length === 1 && before.length === 1) return [before[0]!];
  const pairs = now.flatMap((line, i) => (out[i] === null ? [...free].map((j) => [share(line, before[j]!), i, j] as const) : [])).filter(([n]) => n > 0.6).sort((a, b) => b[0] - a[0]);
  for (const [, i, j] of pairs) if (out[i] === null && free.delete(j)) out[i] = before[j]!;
  return out;
}
/** Words that changed one after the other read as one change, not as many with a space between. */
function joined(parts: Part[]): Part[] {
  const out: Part[] = [];
  for (let i = 0; i < parts.length;) {
    let end = i;
    while (parts[end] && (parts[end]!.kind !== 'same' || (end > i && !parts[end]!.text.trim() && parts[end + 1]))) end += 1;
    const run = parts.slice(i, end);
    const texts = (['gone', 'new'] as const).map((kind) => ({ text: run.filter((p) => p.kind !== (kind === 'new' ? 'gone' : 'new')).map((p) => p.text).join(''), kind }));
    if (run.length > 2 && texts.every((p) => p.text.trim())) out.push(...texts);
    else out.push(...(run.length ? run : [parts[end++]!]));
    i = end;
  }
  return out;
}
/** More than this many steps would hold the page up. Then the old text and the new one stand side by side. */
const LIMIT = 1e6;
export function diff(before: string, now: string): Part[] {
  if (before === now) return [{ text: now, kind: 'same' }];
  const [x, y] = [wordsIn(before), wordsIn(now)];
  if (x.length * y.length > LIMIT) return [{ text: before, kind: 'gone' }, { text: now, kind: 'new' }];
  const most = Array.from({ length: x.length + 1 }, () => new Uint32Array(y.length + 1));
  for (let i = x.length - 1; i >= 0; i -= 1) for (let j = y.length - 1; j >= 0; j -= 1) most[i]![j] = x[i] === y[j] ? most[i + 1]![j + 1]! + 1 : Math.max(most[i + 1]![j]!, most[i]![j + 1]!);
  const parts: Part[] = [];
  const put = (text: string, kind: Part['kind']): void => {
    const last = parts.at(-1);
    if (last?.kind === kind) last.text += text;
    else if (text) parts.push({ text, kind });
  };
  for (let i = 0, j = 0; i < x.length || j < y.length;) {
    if (i < x.length && x[i] === y[j]) {
      put(x[i]!, 'same');
      i += 1;
      j += 1;
    } else if (j >= y.length || (i < x.length && most[i + 1]![j]! >= most[i]![j + 1]!)) put(x[i++]!, 'gone');
    else put(y[j++]!, 'new');
  }
  return joined(parts);
}

/** The text of a plan, cut at its headings. */
export interface Section {
  head: string;
  lines: { text: string; dot: boolean }[];
}
export function sectionsOf(content: string): Section[] {
  const out: Section[] = [{ head: '', lines: [] }];
  for (const line of content.split(/\r?\n/)) {
    const [, head] = /^#{1,6} +(.*)$/.exec(line) ?? [];
    if (head !== undefined) out.push({ head, lines: [] });
    else if (line.trim()) out.at(-1)!.lines.push({ text: line.replace(/^\s*[-*] +/, ''), dot: /^\s*[-*] +/.test(line) });
  }
  return out.filter((s) => s.head || s.lines.length);
}
export interface MarkedSection {
  head: Part[];
  lines: { parts: Part[]; dot: boolean }[];
}
const plain = (text: string, kind: Part['kind'] = 'same'): Part[] => [{ text, kind }];
/** The text of a plan. With the one before it, everything that is new or gone is marked, whole sections too. */
export function compare(content: string, before: string | null): MarkedSection[] {
  const now = sectionsOf(content);
  if (before === null) return now.map((s) => ({ head: plain(s.head), lines: s.lines.map((l) => ({ parts: plain(l.text), dot: l.dot })) }));
  const old = sectionsOf(before);
  const out = now.map((s): MarkedSection => {
    const at = old.findIndex((o) => o.head === s.head);
    const was = at < 0 ? null : old.splice(at, 1)[0]!;
    const from = pairLines(s.lines.map((l) => l.text), was?.lines.map((l) => l.text) ?? []);
    const used = [...from];
    const gone = (was?.lines ?? []).filter((l) => {
      const i = used.indexOf(l.text);
      if (i >= 0) used[i] = null;
      return i < 0;
    });
    return {
      head: plain(s.head, was ? 'same' : 'new'),
      lines: [...s.lines.map((l, i) => ({ parts: from[i] == null ? plain(l.text, 'new') : diff(from[i], l.text), dot: l.dot })), ...gone.map((l) => ({ parts: plain(l.text, 'gone'), dot: l.dot }))],
    };
  });
  return [...out, ...old.map((s) => ({ head: plain(s.head, 'gone'), lines: s.lines.map((l) => ({ parts: plain(l.text, 'gone'), dot: l.dot })) }))];
}
