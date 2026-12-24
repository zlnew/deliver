import type { Page } from '@playwright/test';

/** Where this folder is meant to look different, picture by picture. Each has a row in "Deviations
 *  from the mockup" in README.md. The picture is not skipped and gets no tolerance: `edit` makes the
 *  one allowed change on the page of the mockup, and after it every pixel has to be the same. */
export interface Deviation {
  why: string;
  pictures: string[];
  edit(page: Page, picture: string): Promise<void>;
}
const at = (name: string, ...sizes: (number | string)[]): string[] => sizes.map((size) => `${name}-${size}`);

/** Not compared: a known gap, see "Conformance" in README.md. The line beside the decision moves the
 *  button of this dialog under the resting mouse, and an edit of the mockup cannot repeat that. */
export const DROPPED = new Set(['review-override-1440']);

export const DEVIATIONS: Deviation[] = [
  {
    why: 'The server knows the size of a file only when it has a copy, so "Size" is left out (REST §6.3).',
    pictures: [
      ...at('file-binary', 390, 820, 1440), ...at('file-pdf', 390, 820, 1440), ...at('file-in-receipt', 390, 820, 1440),
      ...at('ledger-receipt', 820), ...at('detail-stale-check', 820, 1440),
      // The page above is shorter, so it is scrolled less far: one icon is drawn a fraction of a pixel lower.
      ...at('ledger-receipt-exact', 1440),
    ],
    edit: async (page, picture) => {
      await remove(page, '.file dt', /^Size$/, true);
      if (!picture.startsWith('file-')) return;
      // The list beside a short file had scrolled with it, as far as the longer page let it.
      await page.evaluate(() => {
        const part = [...document.querySelectorAll('details:has(> div .file), details:has(.file)')].filter((e) => e.checkVisibility()).at(-1);
        const pane = part?.closest('.pane');
        if (!part || !pane || !pane.scrollTop) return;
        pane.scrollTop = 0;
        part.scrollIntoView({ block: 'start' });
      });
    },
  },
  {
    why: 'The banner of a lost decision has a second wording, so its sentence is two pieces of text. The words are the same; a few letters are drawn a fraction of a pixel further.',
    pictures: at('pending', 1440),
    edit: async (page, picture) => {
      await besideDecision(page, picture);
      await page.evaluate(() => {
        const walk = document.createTreeWalker(document.querySelector('.pending')!, NodeFilter.SHOW_TEXT);
        for (let node = walk.nextNode() as Text | null; node; node = walk.nextNode() as Text | null) {
          const cut = node.data.indexOf('It still shows');
          if (cut > 0) { node.splitText(cut); return; }
        }
        throw new Error('The sentence is not one text any more');
      });
    },
  },
  {
    why: 'The exact message has the receipt in it, as it is sent (REST §6.8). Folded, only the number of lines shows it.',
    pictures: [...at('ledger-message-exact', 360, 390, 820, 1440), ...at('ledger-message-copied', 360, 390, 820, 1440)],
    edit: (page) => replace(page, 'figure button', 'Show all 16 lines', 'Show all 34 lines'),
  },
  {
    why: 'The approve dialog names exactly the tasks that will pause (REST §6.5).',
    pictures: at('specs-approve', 390, 820, 1440),
    edit: (page) => replace(
      page, 'dialog p', '14 open tasks follow an older version. If a rule that a task uses has changed, the task pauses and comes to you:',
      '14 open tasks pause and come to you, because a rule they follow has changed:',
    ),
  },
  {
    why: 'The server searches the history and does not know the words of the UI, so "Receipt issued" is no match for "receipt" (REST §6.4).',
    pictures: at('ledger-events-search', 390, 820, 1440),
    edit: (page) => remove(page, '.audit details .event strong', /^Receipt issued$/),
  },
  {
    why: 'The saved list also says why nothing can be decided (README, "Deviations from the mockup").',
    pictures: at('offline-copy', 390, 820, 1440),
    edit: (page) => replace(
      page, '.panel p', 'This list was saved on this device today at 05:00 PM. It may be out of date.',
      'This list was saved on this device today at 05:00 PM. It may be out of date. You can read it, but you cannot decide until you are back.',
    ),
  },
  {
    why: 'The list of words has three more: two for text that looks different (security review), one for a new version of Deliver (REST §6.9).',
    pictures: [...at('help-words', 390, 820, 1440), ...at('help-counters', 390, 820, 1440)],
    edit: (page, picture) => page.evaluate(([top, ...entries]) => {
      // The words are sorted, so each one stands before its neighbour.
      for (const [neighbour, ...words] of entries as string[][]) {
        const next = document.querySelector(`[data-term="${neighbour}"]`)!;
        const entry = next.cloneNode(true) as HTMLElement;
        entry.dataset.term = 'new';
        [...entry.children].forEach((line, i) => (words[i] ? (line.textContent = words[i]) : line.remove()));
        next.before(entry);
      }
      document.querySelector(top as string)!.scrollIntoView({ block: 'start' });
    }, [
      picture.startsWith('help-words') ? '[data-term="outbox"]' : '#counters-title',
      [
        'webhook', 'New version of Deliver',
        'Deliver itself was changed or repaired while this page was open. The page goes on as before until you load it again.',
        'For example: A button had a wrong word on it. Load the new version, and the word is right.',
      ],
      [
        'outbox', 'Hidden character',
        'A character that people cannot see but programs read. Some are harmless. Some change the reading direction, so the text looks different from what a program does with it. Deliver puts a mark in its place.',
        'For example: A line reads “pay the customer”, but a program sees two other words in it.',
      ],
      [
        'outbox', 'Letter from another alphabet',
        'Some letters look the same in two alphabets, but a program sees two different ones. Deliver marks a letter when one word mixes alphabets. A word that is written in one alphabet has no mark.',
        'For example: In “p\u0430yee” the second letter is Cyrillic. It is not the same word as “payee”.',
      ],
    ]),
  },
  {
    why: 'Beside the button that decides, a line says how much of a long file is on the screen (security review; README, "Text that looks different from what a program reads").',
    pictures: [
      ...at('topbar-healthy', 390, 820, 1440, 360, '360-text200'), ...at('connection-updating', 390, 820, 1440, 360, '360-text200'),
      ...at('connection-reconnecting', 390, 820, 1440, 360, '360-text200', '1440-text200'), ...at('connection-offline', 390, 820, 1440, 360, '360-text200'),
      ...at('connection-stale', 390, 820, 1440, 360, '360-text200'), ...at('connection-closed', 390, 820, 1440),
      ...at('connection-in-dialog', 390, 820, 1440, 360, '360-text200'), ...at('detail-asked', 390, 820, 1440, 360, '360-text200'),
      ...at('file-code', 390, 820, 1440, '360-text200'), ...at('file-code-content', 390, 820, 1440, '360-text200'), ...at('file-long', 390, 820, 1440, '360-text200'),
      ...at('file-markdown', 390, 820, 1440, '360-text200'), ...at('detail-failed', 390, 820, 1440, 360, 412, 768, 1280, '844-landscape', '390-text200'),
      ...at('detail-high-risk', 390, 820, 1440), ...at('detail-borderline', 390, 820, 1440),
      ...at('review-choose', 390, 820, 1440, 360, 412, 768, 1280, '844-landscape', '390-text200', '844-landscape-text200'), ...at('review-approve', 390, 820, 1440),
      ...at('review-override', 390, 820), ...at('review-changes', 390, 820, 1440), ...at('review-reject', 390, 820, 1440), ...at('review-conflict', 390, 820, 1440),
      ...at('pending', 390, 820), ...at('word-number', 820, 1440), ...at('word-in-detail', 820, 1440), ...at('attention-filters', 1440), ...at('review-repin-done', 1440),
    ],
    edit: besideDecision,
  },
];

/** The line above "Make a decision" and above "Approve and finish". With large text on a phone, a bar
 *  with that line does not stick. */
async function besideDecision(page: Page, picture: string): Promise<void> {
  const done = await page.evaluate((name) => {
    const ticket = [...document.querySelectorAll('.ticket')].filter((e) => e.checkVisibility() && e.querySelector('.file')).at(-1);
    const total = /Showing the first 200 lines of ([\d,]+)/.exec(ticket?.textContent ?? '')?.[1] ?? /Show all (\d+) lines/.exec(ticket?.textContent ?? '')?.[1];
    if (!ticket || !total) return 0;
    const css = document.createElement('style');
    const loose = 'footer:has(.beside) { position: relative !important; } dialog:has(footer .beside) { overflow: auto !important; grid-template-rows: auto auto auto !important; } dialog:has(footer .beside) .body { overflow: visible !important; }';
    css.textContent = `.beside { flex: 1 1 100%; display: grid; gap: var(--sp1); } .beside button { flex: none !important; margin-block: calc(-1 * var(--sp3)); padding-inline: 0; }
      @container app (max-width: 18rem) { ${loose} } @media (max-height: 480px) { @container app (max-width: 30rem) { ${loose} } }`;
    document.head.append(css);
    const approve = [...document.querySelectorAll('dialog[open] footer')].filter((e) => /Approve (and finish|anyway)/.test(e.textContent ?? ''));
    const bars = [ticket.querySelector(':scope > footer'), ...approve].filter((e) => e !== null);
    const pane = [...document.querySelectorAll('.pane, .ticket .scroll')].filter((e) => e.contains(ticket.querySelector('.file')) && e.scrollTop > 0).at(-1);
    const before = pane && { top: pane.scrollTop, end: pane.scrollHeight - pane.clientHeight };
    const height = bars[0]!.getBoundingClientRect().height;
    for (const bar of bars) {
      const line = document.createElement('div');
      line.className = 'beside';
      line.innerHTML = `<p><strong class="gold">Only the first 12 of ${total} lines are shown.</strong> <button type="button" class="flat link">See all lines</button></p>`;
      bar.prepend(line);
    }
    // The page had been scrolled to a button or a part of the file, which the taller bar moves. The bar
    // grows by half a pixel too, and where the click lands decides which way that is rounded.
    if (pane && before) {
      const grown = bars[0]!.getBoundingClientRect().height - height;
      if (/^file-(code-content|long|markdown)/.test(name)) {
        pane.scrollTop = 0;
        [...ticket.querySelectorAll('.proof')].at(-1)!.scrollIntoView({ block: 'start' });
      } else if (name.startsWith('detail-')) pane.scrollTop = before.top + (/^detail-(asked-820|asked-1440|failed-1440|failed-1280|failed-844-landscape)$/.test(name) ? Math.floor(grown) : Math.ceil(grown));
      else if (name.startsWith('file-')) return bars.length;
      else if (getComputedStyle(bars[0]!).position === 'relative') pane.scrollTop = pane.scrollHeight;
      else if (before.top >= before.end - 1) pane.scrollTop = before.top + Math.floor(grown);
    }
    return bars.length;
  }, picture);
  if (!done) throw new Error('No review with a long file');
}
async function replace(page: Page, selector: string, from: string, to: string): Promise<void> {
  const done = await page.evaluate(([where, old, next]) => {
    const hits = [...document.querySelectorAll(where!)].filter((e) => e.textContent?.trim() === old && e.checkVisibility());
    hits.forEach((e) => (e.textContent = next!));
    return hits.length;
  }, [selector, from, to]);
  if (done !== 1) throw new Error(`"${from}" is there ${done} times`);
}
/** Removes the row of a fact (`pair`: its name and its value) or of a list entry. */
async function remove(page: Page, selector: string, text: RegExp, pair = false): Promise<void> {
  const done = await page.evaluate(([where, source, both]) => {
    const hits = [...document.querySelectorAll(where as string)].filter((e) => new RegExp(source as string).test(e.textContent?.trim() ?? '') && e.checkVisibility());
    for (const e of hits) {
      if (both) {
        const row = e.parentElement!;
        if (row.matches('dl')) { e.nextElementSibling!.remove(); e.remove(); } else row.remove();
      } else e.closest('details')!.remove();
    }
    return hits.length;
  }, [selector, text.source, pair] as const);
  if (!done) throw new Error(`Nothing to remove: ${text}`);
}
