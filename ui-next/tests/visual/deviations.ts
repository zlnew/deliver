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
    edit: (page) => page.evaluate(() => {
      const walk = document.createTreeWalker(document.querySelector('.pending')!, NodeFilter.SHOW_TEXT);
      for (let node = walk.nextNode() as Text | null; node; node = walk.nextNode() as Text | null) {
        const cut = node.data.indexOf('It still shows');
        if (cut > 0) { node.splitText(cut); return; }
      }
      throw new Error('The sentence is not one text any more');
    }),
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
    why: 'The list of words has one more, for a new version of Deliver (REST §6.9).',
    pictures: [...at('help-words', 390, 820, 1440), ...at('help-counters', 820, 1440)],
    edit: (page, picture) => page.evaluate(([top, ...words]) => {
      const next = document.querySelector('[data-term="webhook"]')!;
      const entry = next.cloneNode(true) as HTMLElement;
      entry.dataset.term = 'version';
      [...entry.children].forEach((line, i) => (words[i] ? (line.textContent = words[i]) : line.remove()));
      next.before(entry);
      document.querySelector(top!)!.scrollIntoView({ block: 'start' });
    }, [
      picture.startsWith('help-words') ? '[data-term="outbox"]' : '#counters-title',
      'New version of Deliver',
      'Deliver itself was changed or repaired while this page was open. The page goes on as before until you load it again.',
      'For example: A button had a wrong word on it. Load the new version, and the word is right.',
    ]),
  },
];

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
