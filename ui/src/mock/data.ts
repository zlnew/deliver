import type { Draft, Store } from './store.ts';
import { TWO_COFFEES } from './picture.ts';

const RULE = 'The work does what this plan says, and nothing else.';
const MIN = 60_000;
const plan = (why: string, will: string[], same: string, worst: string): string => `## Why\n${why}\n## What will be there\n${will.map((w) => `- ${w}`).join('\n')}\n## What stays the same\n- ${same}\n## The worst that can happen\n${worst}`;
const rest: Draft['reqs'][number] = { name: 'rest', title: 'Nothing else changes', checks: [{ name: 'rule', text: RULE }] };

/** Two empty projects, one that is easy to read, and one with far too much in it. */
export function fill(store: Store): void {
  const start = Date.now();
  const ago = (minutes: number): void => { store.clock = start - minutes * MIN; };
  ago(60 * 24 * 40);
  store.add('billing', 'Payments');
  store.add('editorial', 'Publishing');
  expenses(store, ago);
  shop(store, ago);
  store.clock = null;
}

function expenses(store: Store, ago: (minutes: number) => void): void {
  const p = 'expenses';
  store.add(p, 'Expense tracker');
  ago(180);
  const bank = store.draft(p, {
    title: 'Bring in your bank file', by: 'worker-a',
    content: plan('You type every expense by hand, although your bank already has the list.', ['Drop the file from your bank on the page, and the expenses are there.', 'What you typed yourself before is found and not added twice.'], 'Expenses you typed yourself are never changed.', 'An expense is in there twice. You see both, and can remove one.'),
    reqs: [
      { name: 'right', title: 'Bank files come in without a mistake', checks: [{ name: 'files', text: 'Three real bank files give exactly the expected expenses.' }] },
      { name: 'twice', title: 'Nothing is added twice', checks: [{ name: 'again', text: 'The same file twice adds nothing the second time.' }] }, rest,
    ],
  });
  ago(170);
  store.approve(p, bank, 1);
  const read = store.plan(p, bank, 'Read the bank file', 'Turns the file from your bank into a list of expenses.', ['files', 'rule']);
  const skip = store.plan(p, bank, 'Skip what is already there', 'Finds the expenses you typed yourself, and does not add them again.', ['again', 'rule']);
  ago(150);
  store.launch(p, read, 'worker-a', '# Read the bank file\n\nReads three kinds of files.\n', 'Three kinds of files work.');
  store.show(p, read, 0, true, 'test script', '188 tests passed.', 'https://ci.example/run/188', { text: '$ npm test\n\n files.test   three real bank files\n   ok  north-bank.csv    214 expenses, 214 expected\n   ok  city-bank.csv      96 expenses,  96 expected\n   ok  old-bank.txt       41 expenses,  41 expected\n\n 188 passed, 0 failed, 0 skipped\n took 6.2 s' });
  store.show(p, read, 1, true, 'reader-d', 'Three real files, no mistake.', null, { text: 'before  1,204 expenses   sum 48,310.55\nafter   1,555 expenses   sum 61,902.13\n\nthe 1,204 old ones, compared one by one\n  changed   0\n  gone      0' });
  ago(140);
  store.launch(p, skip, 'worker-b', '# Skip what is there\n\nTwo coffees on one day stay two coffees.\n');
  store.show(p, skip, 0, true, 'reader-e', 'The file went in twice. Nothing is there twice.', null, { picture: TWO_COFFEES });
  store.show(p, skip, 1, true, 'test script', '193 tests passed.', null, { text: '$ npm test -- again\n\n first time    214 added\n second time     0 added, 214 already there\n\n 193 passed, 0 failed' });

  ago(100);
  const totals: Draft = {
    title: 'Monthly totals in a blink', by: 'worker-b',
    content: plan('The totals page takes 6 seconds when a year is full.', ['The totals page opens in under half a second, also with 10 years of expenses.', 'While it loads, you see the last known totals.'], 'Every number stays the same as today.', 'A total is old for a moment after you add an expense.'),
    reqs: [
      { name: 'right', title: 'The numbers stay right', checks: [{ name: 'equal', text: 'The old and the new totals are equal for 10,000 made-up expenses.' }] },
      { name: 'fast', title: 'The page is fast', checks: [{ name: 'speed', text: 'The page opens in 0.5 seconds, also on an old phone.' }] },
      { name: 'old', title: 'You can see when a total is old', checks: [{ name: 'updating', text: 'After a minute without news, the total says “updating”.' }] },
      { name: 'calm', title: 'Loading feels calm', checks: [{ name: 'look', kind: 'HUMAN', text: 'You looked at the page while it loads, and you like it.' }] }, rest,
    ],
  };
  const fast = store.draft(p, totals);
  ago(95);
  store.approve(p, fast, 1);
  const once = store.plan(p, fast, 'Count each month once', 'Keeps a total per month instead of adding everything up each time.', ['equal']);
  const show = store.plan(p, fast, 'Show totals while they load', 'The page shows the last known totals at once, and updates them.', ['look', 'rule']);
  const phone = store.plan(p, fast, 'Make it fast on an old phone', 'Sends less to the phone, so the page opens in half a second there too.', ['speed', 'rule']);
  store.plan(p, fast, 'Warn when totals are old', 'Says “updating” when a total is older than a minute.', ['updating', 'rule']);
  ago(60);
  store.launch(p, once, 'worker-b', '# One total per month\n');
  store.show(p, once, 0, true, 'worker-b', 'Same numbers for 10,000 made-up expenses.');
  ago(40);
  store.launch(p, phone, 'worker-c', '# Fewer pictures\n');
  store.show(p, phone, 0, false, 'test script', 'Opens in 1.6 seconds on the old phone.', null, { text: '5 times on the old phone\n  1.7  1.6  1.6  1.5  1.6\nmiddle 1.6 s, asked 0.5 s' });
  ago(12);
  store.launch(p, phone, 'worker-c', '# Fewer pictures\n\nAnd smaller ones.\n', 'Smaller pictures at the start.');
  store.show(p, phone, 0, false, 'test script', 'Opens in 0.9 seconds on the old phone.', null, { text: 'The totals page, opened 5 times on the old phone\n\n  1   0.94 s\n  2   0.91 s\n  3   0.90 s\n  4   0.88 s\n  5   0.90 s\n\nmiddle   0.90 s\nasked    0.50 s\n\nslowest part: totals.jpg, 410 KB, 0.52 s' });
  ago(9);
  store.launch(p, show, 'worker-c', `# Totals while they load\n\n${Array.from({ length: 40 }, (_, i) => `${i + 1}. The total of month ${i + 1} is on the page at once.`).join('\n')}\n`, 'The last known totals are there at once.', 'https://preview.example/totals');
  store.show(p, show, 1, true, 'reader-d', 'No number changed.', null, { text: '120 months, old page and new page\n  equal      120\n  different    0' });

  ago(30);
  const bill = store.draft(p, {
    title: 'Split a bill with a friend', by: 'worker-c',
    content: plan('You pay for dinner, and a friend pays you back. Today that looks like income.', ['Mark an expense as shared, and say who owes you how much.'], 'Your monthly totals count only your own part.', 'A total is too high until the friend has paid.'),
    reqs: [{ name: 'once', title: 'A shared bill counts once', checks: [{ name: 'half', text: 'A dinner of 60 shared by two adds 30 to your month.' }] }, { name: 'who', title: 'You see who owes you', checks: [{ name: 'names', text: 'Three open debts show three names and three amounts.' }] }],
  });
  ago(28);
  store.approve(p, bill, 1);
  const mark = store.plan(p, bill, 'Mark an expense as shared', 'A switch on each expense, and a field for the friend.', ['half', 'names']);
  ago(60 * 26);
  store.ask(p, phone, 'worker-c', 'The pictures are the heavy part. May I load them only after somebody scrolls to them?');
  ago(60 * 25);
  store.answer(p, phone, 'Yes, but keep the first one. Without it the page looks broken.');
  ago(14);
  store.ask(p, mark, 'worker-c', 'A friend owes 30 and pays back 25. Is the debt gone, or do the last 5 stay open?');

  ago(25);
  const take = (rows: string, more: string, extra: boolean): Draft => ({
    title: 'Take your expenses with you', by: 'worker-a',
    content: plan('You asked for a way to give last year’s expenses to somebody else. Today the only way is to copy them by hand.', ['A “Download” button on the Expenses page.', `The file has the date, the shop, the category${more} of every expense you can see on the page.`, 'Your filters count: filter on 2025 and you get only 2025.'], 'Nothing in your expenses changes. This only reads.', `A very large download could make the app slow for a minute. It stops at ${rows} rows and says so.`),
    reqs: [{ name: 'right', title: 'The file is right', checks: [{ name: 'three', text: 'A file with 3 known expenses is right, letter for letter.' }, ...(extra ? [{ name: 'currency', text: 'An expense in another currency shows that currency.' }] : [])] }, { name: 'see', title: 'You get what you see', checks: [{ name: 'filter', text: 'A filter on one year gives only that year.' }] }, rest],
  });
  const down = store.draft(p, take('50,000', ' and the amount', false));
  ago(8);
  store.draft(p, take('20,000', ', the amount and the currency', true), down);

  // Only one look is missing here. With it, the last light arrives and the star goes nova.
  ago(50);
  const search = store.draft(p, {
    title: 'Find any expense in a second', by: 'worker-b',
    content: plan('To find one old expense you scroll through months.', ['Type a word or an amount, and the expense is there.'], 'The list looks as it does today.', 'An expense exists and is not found.'),
    reqs: [{ name: 'found', title: 'Every expense can be found', checks: [{ name: 'hundred', text: '100 searches find exactly the right expenses.' }] }, { name: 'eyes', title: 'It feels like nothing', checks: [{ name: 'feel', kind: 'HUMAN', text: 'You searched for something old, and it was just there.' }] }],
  });
  ago(48);
  store.approve(p, search, 1);
  const index = store.plan(p, search, 'Remember every word', 'Keeps a list of all words, so nothing is searched twice.', ['hundred']);
  const seek = store.plan(p, search, 'Search as you type', 'Shows what fits after every letter.', ['feel']);
  ago(20);
  store.launch(p, index, 'worker-b', '# Remember every word\n');
  store.show(p, index, 0, true, 'test script', '100 of 100 searches were right.', null, { text: 'searches   100\nright      100\nmissed       0\ntoo many     0\n\nfirst three\n  "coffee"     38 found, 38 expected\n  "18.40"       2 found,  2 expected\n  "march bus"  11 found, 11 expected' });
  ago(6);
  store.launch(p, seek, 'worker-b', '# Search as you type\n\nEach letter makes the list shorter.\n', 'You type, and the list gets shorter.');

  ago(60 * 30);
  store.draft(p, { title: 'Share your month with everybody', by: 'worker-b', content: plan('Some apps have a public page for your month.', ['A page with your totals that anybody can open.'], 'Nothing is shared before you say so.', 'Somebody sees what you did not want to show.'), reqs: [{ name: 'page', title: 'Anybody can open the page', checks: [{ name: 'open', text: 'The page opens without signing in.' }] }] }, undefined, 'REJECTED', 'No. My spending is nobody’s business. Do not come back with another way to share it.');
  ago(35);
  store.draft(p, { title: 'Keep a photo of every receipt', by: 'worker-a', content: plan('Paper fades, and the shop asks for it after a year.', ['Take a photo, and it stays with the expense.'], 'Expenses without a photo look as today.', 'The photos fill your disk.'), reqs: [{ name: 'photo', title: 'The photo stays with the expense', checks: [{ name: 'year', text: 'A photo from a year ago opens with its expense.' }] }] }, undefined, 'CHANGES', 'Good idea, but the photos stay on my own computer. No cloud.');
  ago(11);
  store.draft(p, { title: 'A warning before the money is gone', by: 'worker-b', content: plan('You see that a month was too expensive when it is over.', ['Say how much you want to spend in a month.', 'At 80 percent the page tells you.'], 'It never stops you from adding an expense.', 'The warning comes too often, and you stop reading it.'), reqs: [{ name: 'eighty', title: 'The warning comes in time', checks: [{ name: 'at', text: 'At 80 of 100 the warning is there. At 79 it is not.' }] }, { name: 'once', title: 'It comes only once', checks: [{ name: 'one', text: 'Ten more expenses in the same month give no second warning.' }] }, rest] });
  ago(2);
  store.draft(p, { title: 'Expenses in another currency', by: 'worker-c', content: plan('A coffee in Prague is not 95 euro.', ['Choose the currency of an expense.'], 'Old expenses stay in euro.', 'A rate is wrong for one day.'), reqs: [{ name: 'rate', title: 'The rate is that of the day', checks: [{ name: 'day', text: 'Three known days give three known rates.' }] }] }, undefined, 'WRITING');

  const at = (minutes: number): string => new Date(Date.now() - minutes * MIN).toISOString();
  store.project(p).listeners = [
    { name: 'phone', events: ['spec.proposed', 'task.asked', 'attention.opened'], state: 'LISTENING', since: at(60 * 50), limit: 30, heard: { type: 'attention.opened', about: 'SPEC-001', title: 'Search as you type', at: at(6) }, behind: 0, lost: [] },
    { name: 'chat', events: ['task.delivered', 'spec.proven'], state: 'TRYING', since: at(60 * 20), limit: 30, heard: { type: 'task.delivered', about: 'SPEC-001', title: 'Skip what is already there', at: at(138) }, behind: 1, lost: [{ type: 'spec.proven', event_id: 'EVT-000001', about: 'SPEC-001', title: 'Bring in your bank file', at: at(137), why: 'exit code 7' }] },
    { name: 'workshop', events: ['spec.approved'], state: 'AWAY', since: at(60 * 9), limit: 30, heard: { type: 'spec.approved', about: 'SPEC-001', title: 'Monthly totals in a blink', at: at(60 * 10) }, behind: 2, lost: [] },
  ];
}

function shop(store: Store, ago: (minutes: number) => void): void {
  const p = 'shop';
  let seed = 7;
  const pick = <T>(list: T[]): T => list[(seed = (seed * 16807) % 2147483647) % list.length]!;
  const name = (): string => [
    pick(['Move', 'Speed up', 'Repair', 'Rename', 'Test', 'Split', 'Clean up', 'Show', 'Hide', 'Check']), pick(['the basket', 'the price list', 'the invoice', 'the search page', 'returns', 'the stock count', 'gift cards', 'the order mail', 'discounts', 'the tax table']),
    pick(['for guests', 'on phones', 'in the back office', 'for old orders', 'in the summer sale', 'for Belgium', 'after midnight', 'for big companies'])].join(' ');
  const LONG = 'Let customers of the Belgian, Dutch, French and German shops pay later for everything in their basket, except gift cards, tobacco, medicine and orders that another customer already returned once';
  const ADDRESS = 'https://shop.example/a/very/long/address/without/any/space/that/an/agent/once/used/as/the/title/of/a/task/and/nobody/stopped/it?because=nobody&looked=at&the=screen';
  ago(60 * 24 * 39);
  store.add(p, 'A lot of data');
  const reqs = (n: number): Draft['reqs'] => Array.from({ length: n }, (_, i) => ({ name: `r${i}`, title: name(), checks: [{ name: `a${i}`, text: `${name()}: the old and the new result are equal.` }, { name: `b${i}`, kind: i % 5 === 4 ? 'HUMAN' as const : 'PROOF' as const, text: i % 5 === 4 ? 'You tried it, and it works the way you want.' : RULE }] }));
  const content = (n: number): string => plan(`${name()} takes too long.`, Array.from({ length: n }, () => `${name()}.`), 'Every order that exists today.', 'An order is late.');
  const SPECS = 200;
  const DRAFTS = 8;
  const sizes: number[] = [];
  for (let i = 1; i <= SPECS; i += 1) {
    ago(50_000 - i * 200);
    const last = i === SPECS;
    const size = last ? 60 : 3 + (i % 3);
    const draft: Draft = { title: last ? LONG : name(), by: `worker-${i % 20}`, content: content(last ? 40 : 3), reqs: reqs(size) };
    const key = store.draft(p, draft);
    sizes.push(size);
    if (last) store.draft(p, { ...draft, content: draft.content.replace(/^- .*$/m, '- One thing that was not in the plan before.'), reqs: draft.reqs.map((r, j) => (j === 17 ? { ...r, title: `${r.title}, slowly` } : r)) }, key);
    if (i <= SPECS - DRAFTS) store.approve(p, key, 1);
  }
  const spec = (i: number): string => `SPEC-${String(i).padStart(3, '0')}`;
  for (let i = 1; i <= 1180; i += 1) {
    const done = i <= 1100;
    ago(done ? 10_000 - i * 8 : 1300 - i);
    const of = done ? 1 + Math.floor((i - 1) / 7) : 158 + (i % 30);
    const r = i % sizes[of - 1]!;
    const eyes = r % 5 === 4;
    const task = store.plan(p, spec(of), i === 1101 ? ADDRESS : i === 1102 ? LONG : name(), `${name()}. ${name()}.`, [`a${r}`, `b${r}`]);
    const who = `worker-${i % 28}`;
    const pass = (check: number): void => store.show(p, task, check, true, i % 12 ? `reader-${i % 14}` : who, `${1200 + (i % 400)} tests passed.`);
    if (!done && i % 5 === 0) continue;
    store.launch(p, task, who, `# ${name()}\n`);
    if (done) {
      if (i % 97 === 0) store.accept(p, task, 'The old system stops tonight. We test it tomorrow.');
      else {
        pass(0);
        if (eyes) store.decide(p, store.project(p).attention.at(-1)!.attention_key, { decision: 'APPROVE', confirm: true });
        else pass(1);
      }
    } else if (i % 5 === 1) store.show(p, task, 0, false, 'test script', `${name()}: not equal.`);
    else if (i % 5 === 2 || i % 5 === 4) pass(0);
  }
  store.project(p).listeners = [{ name: 'workshop', events: ['spec.approved', 'task.rejected'], state: 'STOPPED', since: new Date(Date.now() - 20 * MIN).toISOString(), limit: 30, heard: { type: 'spec.approved', about: 'SPEC-001', title: 'Repair the invoice', at: new Date(Date.now() - 20 * MIN).toISOString() }, behind: 12, lost: [] }];
  // One plan changed and stopped its tasks. Another has a new draft, and still counts as it was.
  for (const [i, approved] of [[160, true], [165, false]] as const) {
    ago(5);
    const old = store.spec(p, spec(i));
    const key = store.draft(p, { title: old.title, by: 'worker-1', content: `${old.content}\n- And one thing more.`, reqs: old.reqs.map((r) => ({ name: r.lineage_id.split('/')[1]!, title: `${r.title}, today`, body: r.body, checks: r.criteria.map((c) => ({ name: c.lineage_id.split('/')[2]!, kind: c.kind, text: c.description })) })) }, spec(i));
    if (approved) store.approve(p, key, old.rev + 1);
  }
}
