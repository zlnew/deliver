/** Made-up work for the pictures: a small expense tracker. Everything goes in through the REST API.
 *
 *  A plan: [title, why, requirements, tasks].
 *  A requirement: [title, more about it, what counts as proof, 'HUMAN' when only the owner can say it].
 *  A task: [title, the numbers of its requirements, what happened].
 *  What happened: 'work' is a new version. [number, 'PASS' or 'FAIL', who, what they saw] is a result. */
const PLANS = [
  ['Bring in your bank file', 'You type every expense by hand, although your bank already has the list.', [
    ['Bank files come in without a mistake', 'Every line of the file becomes one expense.', 'Three bank files give exactly the expected expenses.'],
    ['Nothing is added twice', 'What you typed before is found.', 'The same file twice adds nothing the second time.'],
  ], [
    ['Read the bank file', [1], ['work', [1, 'PASS', 'test script', '188 tests passed.']]],
    ['Skip what is already there', [2], ['work', [2, 'FAIL', 'test script', 'Two coffees on one day became one.'], 'work', [2, 'PASS', 'test script', '193 tests passed.']]],
  ]],
  ['Monthly totals in a blink', 'The totals page takes 6 seconds when a year is full.', [
    ['The numbers stay right', 'Every total is the same as today.', 'The old and the new totals are equal for 10,000 made-up expenses.'],
    ['The page is fast', 'Also with ten years of expenses.', 'The page opens in half a second, also on an old phone.'],
    ['You can see when a total is old', 'An old number never looks new.', 'After a minute without news, the total says “updating”.'],
    ['Loading feels calm', 'Nothing jumps while the page loads.', 'You looked at the page while it loads, and you like it.', 'HUMAN'],
  ], [
    ['Count each month once', [1], ['work', [1, 'PASS', 'test script', 'Same totals for all 10,000 expenses.']]],
    ['Warn when totals are old', [3], []],
    ['Show totals while they load', [4], ['work']],
    ['Make it fast on an old phone', [2], ['work', [2, 'FAIL', 'test script', 'Opens in 1.6 seconds on the old phone.'], 'work', [2, 'FAIL', 'test script', 'Opens in 0.9 seconds on the old phone.']]],
  ]],
  ['Split a bill with a friend', 'You pay for dinner, and a friend pays you back. Today that looks like income.', [
    ['A shared bill counts once', 'Only your own part is in your totals.', 'A dinner of 60 shared by two adds 30 to your month.'],
    ['You see who owes you', 'A name and an amount for each open debt.', 'Three open debts show three names and three amounts.'],
  ], [['Mark an expense as shared', [1, 2], []]]],
  ['Photos of receipts', 'A receipt gets lost, and then you can not give something back.', [
    ['A photo stays with its expense', 'You find it where you typed the expense.', 'A photo is still there after the app starts again.'],
    ['Old photos stay sharp', 'They get smaller, but you can still read them.', 'You can read the smallest text on five old receipts.'],
    ['It works without a network', 'The photo waits on the phone.', 'A photo taken offline arrives later, once.'],
  ], [
    ['Keep the photo', [1], ['work', [1, 'PASS', 'test script', '204 tests passed.']]],
    ['Make photos smaller', [2], ['work', [2, 'PASS', 'reader', 'All five can be read.']]],
    ['Send photos later', [3], ['work']],
  ]],
  ['A budget for each month', 'You find out that a month was too expensive when it is over.', [
    ['You are warned in time', 'Before the money is gone, not after.', 'At 80 percent of a budget there is one message, not two.'],
  ], [['Send one message', [1], ['work', [1, 'PASS', 'test script', '211 tests passed.']]]]],
  ['Take your expenses with you', 'The only way to give your expenses to somebody else is to copy them by hand.', [
    ['The file is right', 'It has every column that you see.', 'A file with 3 known expenses is right, letter for letter.'],
    ['You get what you see', 'Your filters count.', 'A filter on one year gives only that year.'],
  ], null],
];

export async function fill(call, slug, sha256) {
  const at = `/projects/${slug}`;
  await call('POST', '/projects', { slug, name: 'Example: expense tracker' });
  for (const [title, why, asked, tasks] of PLANS) {
    const { spec_key: spec } = await call('POST', `${at}/specs`, { title, content: `## Why\n${why}` });
    const checks = [];
    for (const [name, body, description, kind = 'PROOF'] of asked) {
      const { req_key: req } = await call('POST', `${at}/specs/${spec}/revisions/1/reqs`, { title: name, body });
      const made = await call('PUT', `${at}/reqs/${req}/criteria`, { mode: 'append', criteria: [{ kind, description }] });
      checks.push(...made.ac_keys);
    }
    // A plan without tasks waits for the owner to read it.
    if (!tasks) continue;
    await call('POST', `${at}/specs/${spec}/revisions/1/approve`, { confirm: true });
    for (const [name, numbers, past] of tasks) {
      const made = await call('POST', `${at}/tasks`, { spec_key: spec, rev: 1, tasks: [{ title: name, ac_keys: numbers.map((n) => checks[n - 1]) }] });
      const task = `${at}/tasks/${made.task_keys[0]}`;
      let hash;
      for (const [i, what] of past.entries()) {
        if (what === 'work') await call('POST', `${task}/artifact`, { artifact_uri: 'example://work', artifact_hash: hash = sha256(`${name} ${i}`), summary: name });
        else await call('POST', `${task}/attestations`, { ac_key: checks[what[0] - 1], artifact_hash: hash, status: what[1], attestor: what[2], summary: what[3], light: { text: `${name}: ${what[3]}` } });
      }
    }
  }
}
