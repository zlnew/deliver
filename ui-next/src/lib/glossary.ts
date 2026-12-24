/** Every special word the UI uses, in plain language. One list feeds the small info buttons
 *  next to a word and the full list under Help. */
export interface Entry {
  /** The word as the UI shows it. */
  term: string;
  /** Question on the info button. */
  ask: string;
  /** Another name for the same thing. The exact text and the typed commands use it. */
  also?: string;
  text: string;
  example: string;
}

export const GLOSSARY = {
  agent: {
    term: 'Agent', ask: 'What is an agent?',
    text: 'An AI program that does the work of a task. It hands in a file and waits for the checks.',
    example: 'The agent “builder” writes the refund rules, then hands them in.',
  },
  override: {
    term: 'Approve anyway', ask: 'What does “approve anyway” mean?', also: 'override',
    text: 'You finish a task although something is not in order. You must write why, and the receipt keeps that forever.',
    example: 'Two test orders failed the check, but they were never real orders.',
  },
  attestation: {
    term: 'Check result', ask: 'What is a check result?', also: 'attestation',
    text: 'The recorded outcome of one check on one exact file. If the file changes, the result no longer counts.',
    example: 'Passed: no refund is above the regional limit.',
  },
  check: {
    term: 'Check', ask: 'What are the checks?', also: 'acceptance check, criterion or gate',
    text: 'A test that shows a requirement is met. There are four kinds. Rules: the work is compared with the spec. Test: an automatic test runs. Score: the quality gets a number from 0 to 1. Sign-off: a person approves.',
    example: 'Run 48 refunds and see that none is above the limit.',
  },
  fingerprint: {
    term: 'Fingerprint', ask: 'What is a fingerprint?', also: 'SHA-256 hash',
    text: 'A long code made from the contents of a file. Change one letter and the code is different, so it proves which file you approved.',
    example: 'Somebody edits the file after your approval. The fingerprints no longer match.',
  },
  connection: {
    term: 'Connection', ask: 'What can go wrong with the connection?',
    text: 'While it works, you see nothing about it. Updating: the newest data is loading. Reconnecting: it dropped and comes back by itself. Offline: you can read, but not decide. Out of date: the last update failed, so the page may show old facts.',
    example: 'You lose signal in a lift. The page stays, and the buttons wait until you are back.',
  },
  version: {
    term: 'New version of Deliver', ask: 'What is a new version of Deliver?',
    text: 'Deliver itself was changed or repaired while this page was open. The page goes on as before until you load it again.',
    example: 'A button had a wrong word on it. Load the new version, and the word is right.',
  },
  webhook: {
    term: 'Notification', ask: 'What is a notification?', also: 'webhook',
    text: 'An automatic message from Deliver to another system of yours.',
    example: 'When a task is finished, your payment system hears about it by itself.',
  },
  outbox: {
    term: 'Message list', ask: 'What is the message list?', also: 'outbox',
    text: 'Messages wait here until the other system has received them, so none gets lost when that system is down.',
    example: '1 waiting, 1 failed: the other system did not answer.',
  },
  grant: {
    term: 'Receipt', ask: 'What is a receipt?', also: 'delivery grant',
    text: 'The proof that a task was finished: which file, which checks, and who approved it. It cannot be edited.',
    example: 'Somebody asks who approved the refund letters. The receipt says so.',
  },
  bars: {
    term: 'Check bars', ask: 'What do the small coloured bars mean?',
    text: 'One bar for each kind of check, always in this order: rules, test, score, sign-off. Green: passed. Yellow: waiting for a result or for you. Red: failed or out of date. Grey: this task does not need it.',
    example: 'Green, red, green, grey: the automatic test found a problem, and no sign-off is needed.',
  },
  number: {
    term: 'Number', ask: 'What is a number like TASK-002?',
    text: 'Deliver gives everything its own number, so you can search for it and point to exactly the right one. The first part says what it is: TASK is a task, SPEC a spec, REQ a requirement, AC a check, ATT a check result, ATN a review, GRT a receipt, REF a reference and WH a notification.',
    example: 'Two tasks have almost the same name. TASK-002 and TASK-017 cannot be mixed up.',
  },
  signing: {
    term: 'Signing key', ask: 'What is a signing key?',
    text: 'A secret that Deliver uses to mark each message, so the other system can tell that it is real. The key itself is never shown.',
    example: 'A stranger sends a false message. It has no valid mark, so the other system ignores it.',
  },
  chain: {
    term: 'Receipt chain', ask: 'What is the receipt chain?', also: 'hash chain',
    text: 'Each receipt contains a code from the one before it, like numbered pages in a bound book. Removing or changing one shows.',
    example: 'Someone edits an old receipt. “Verify receipts” names the one that does not fit.',
  },
  reference: {
    term: 'Reference', ask: 'What is a reference?',
    text: 'A source document that a spec is based on.',
    example: 'The company refund policy, version 4.2.',
  },
  requirement: {
    term: 'Requirement', ask: 'What is a requirement?',
    text: 'One rule inside a spec that the finished work must follow. Each one has at least one check.',
    example: 'Stop refunds above the regional limit.',
  },
  risk: {
    term: 'Risk', ask: 'What does risk mean here?',
    text: 'How much harm a mistake could do. Low-risk work can finish by itself when all checks pass. The rest always comes to you.',
    example: 'Releasing high-value credits is high risk.',
  },
  spec: {
    term: 'Spec', ask: 'What is a spec?', also: 'specification',
    text: 'The written agreement of what has to be made. It has numbered versions, and only the version you approved counts.',
    example: '“Refund rules” says that money goes back to the card the customer paid with.',
  },
  drift: {
    term: 'Spec changed', ask: 'What does “spec changed” mean?', also: 'spec drift',
    text: 'A new version of the spec was approved after this task had started, so the task may follow old rules.',
    example: 'The limit was per item. It is now per order, and this task still uses the old rule.',
  },
  task: {
    term: 'Task', ask: 'What is a task?',
    text: 'One piece of work for an agent. It follows one version of one spec, and it finishes with a receipt.',
    example: 'Write the payout report.',
  },
  token: {
    term: 'Access token', ask: 'What is an access token?',
    text: 'A private code that lets you in, like a password. You get it from the person who invited you.',
    example: 'A long row of letters and numbers in the invitation you got.',
  },
  repin: {
    term: 'Update to latest spec', ask: 'What does “update to latest spec” do?', also: 'repin',
    text: 'The task switches to the newest approved version. The agent starts again, and the checks run again.',
    example: 'The task moves from version 1 to version 2 of the refund rules.',
  },
  hidden: {
    term: 'Hidden character', ask: 'What is a hidden character?',
    text: 'A character that people cannot see but programs read. Some are harmless. Some change the reading direction, so the text looks different from what a program does with it. Deliver puts a mark in its place.',
    example: 'A line reads “pay the customer”, but a program sees two other words in it.',
  },
  alphabet: {
    term: 'Letter from another alphabet', ask: 'What is a letter from another alphabet?',
    text: 'Some letters look the same in two alphabets, but a program sees two different ones. Deliver marks a letter when one word mixes alphabets. A word that is written in one alphabet has no mark.',
    example: 'In “p\u0430yee” the second letter is Cyrillic. It is not the same word as “payee”.',
  },
} as const satisfies Record<string, Entry>;
/** The marks inside a text: the word that is seen, and the title that is shown and spoken. */
export type MarkKind = 'direction' | 'hidden' | 'letter';
export const MARKS = {
  direction: { word: 'direction', title: (n: number): string => (n === 1 ? 'Hidden character that changes the reading direction' : `${n} hidden characters that change the reading direction`) },
  hidden: { word: 'hidden', title: (n: number): string => (n === 1 ? 'Hidden character' : `${n} hidden characters`) },
  letter: { word: '', title: (n: number, letters: string, alphabet: string): string => `The ${n === 1 ? 'letter' : 'letters'} “${letters.length > 40 ? `${letters.slice(0, 40)}…` : letters}” ${n === 1 ? 'is' : 'are'} from another alphabet: ${alphabet}` },
} as const;
/** Alphabets with letters that look alike. */
export const ALPHABETS: [name: string, letter: RegExp][] = [
  ['Latin', /\p{Script=Latin}/u], ['Greek', /\p{Script=Greek}/u], ['Cyrillic', /\p{Script=Cyrillic}/u], ['Armenian', /\p{Script=Armenian}/u], ['Cherokee', /\p{Script=Cherokee}/u],
];
export type TermId = keyof typeof GLOSSARY;
export const TERMS = (Object.keys(GLOSSARY) as TermId[])
  .map((id): Entry & { id: TermId } => ({ id, ...GLOSSARY[id] }))
  .sort((a, b) => a.term.localeCompare(b.term));
