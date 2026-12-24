import type { ErrorCode } from '../lib/api.ts';

export const SCENARIOS = {
  normal: 'Normal',
  'empty-project': 'Empty project',
  'empty-db': 'Empty database',
  large: 'Large (200+)',
  failing: 'Everything failing',
  mismatch: 'Files do not match',
} as const;
export type Scenario = keyof typeof SCENARIOS;
/** What happens to the next write. */
export type WriteFault = 'none' | 'conflict' | 'lost-reply' | 'lost-request';

interface Saved {
  scenario: Scenario;
  latency: number;
  offline: boolean;
  requireToken: boolean;
}
const STORAGE_KEY = 'mock.controls';
const DEFAULTS: Saved = { scenario: 'normal', latency: 450, offline: false, requireToken: true };

function load(): Saved {
  let saved: Partial<Saved> = {};
  try {
    saved = JSON.parse(sessionStorage.getItem(STORAGE_KEY) ?? '{}') as Partial<Saved>;
  } catch {
    // A broken value only loses the dev panel settings.
  }
  const url = new URLSearchParams(location.search);
  const scenario = url.get('scenario');
  const latency = url.get('latency');
  return {
    ...DEFAULTS,
    ...saved,
    ...(scenario && scenario in SCENARIOS ? { scenario: scenario as Scenario } : {}),
    ...(latency !== null && Number.isFinite(Number(latency)) ? { latency: Number(latency) } : {}),
    ...(url.has('offline') ? { offline: url.get('offline') === '1' } : {}),
    ...(url.has('auth') ? { requireToken: url.get('auth') === '1' } : {}),
  };
}

/** Switches of the simulated server. The dev panel and the tests drive these. */
export class Controls {
  #saved = $state<Saved>(load());
  failNext = $state(false);
  next401 = $state(false);
  writeFault = $state<WriteFault>('none');
  /** For the tests. The submitted file changes faster than it can be read. */
  movingFile = false;
  /** For the tests. The next stream that names a position is refused, as after a restored backup. */
  forgetPosition = false;
  /** For the tests. The start frame waits this many milliseconds longer. */
  startDelay = Number(new URLSearchParams(location.search).get('start') ?? 0);
  /** For the tests. A read that starts while this is set gets its answer only when it resolves,
   *  and fails when it rejects. */
  gate: Promise<void> | null = null;
  /** For the tests. A write that starts while this is set waits for it. */
  writeGate: Promise<void> | null = null;
  /** For the tests. Where each stream wanted to start. Null is "now". */
  readonly starts: (string | null)[] = [];
  readonly #onOffline = new Set<() => void>();

  get scenario(): Scenario {
    return this.#saved.scenario;
  }
  /** A new data set needs a fresh start. "Everything failing" applies in place, so the views show
   *  their stale state over the data they already have. */
  setScenario(next: Scenario): void {
    const inPlace = next === 'failing' || (this.scenario === 'failing' && next === 'normal');
    this.#save({ scenario: next });
    if (!inPlace) {
      const url = new URL(location.href);
      url.searchParams.delete('scenario');
      history.replaceState(null, '', url);
      location.reload();
    }
  }
  get latency(): number {
    return this.#saved.latency;
  }
  set latency(value: number) {
    this.#save({ latency: value });
  }
  /** 450 ms gives the default 200 to 700 ms. */
  get range(): [number, number] {
    return [Math.round(this.latency * 0.445), Math.round(this.latency * 1.555)];
  }
  get offline(): boolean {
    return this.#saved.offline;
  }
  set offline(value: boolean) {
    this.#save({ offline: value });
    if (value) this.#onOffline.forEach((fn) => fn());
  }
  get requireToken(): boolean {
    return this.#saved.requireToken;
  }
  set requireToken(value: boolean) {
    this.#save({ requireToken: value });
  }
  /** Cuts the connection once. The app gets it back by itself. */
  drop(): void {
    this.#onOffline.forEach((fn) => fn());
  }
  onOffline(fn: () => void): () => void {
    this.#onOffline.add(fn);
    return () => this.#onOffline.delete(fn);
  }

  takeReadFault(): ErrorCode | null {
    if (this.next401) {
      this.next401 = false;
      return 'UNAUTHORIZED';
    }
    if (this.failNext || this.scenario === 'failing') {
      this.failNext = false;
      return 'INTERNAL_ERROR';
    }
    return null;
  }
  takeWriteFault(): WriteFault {
    const fault = this.writeFault;
    this.writeFault = 'none';
    return fault;
  }

  #save(change: Partial<Saved>): void {
    this.#saved = { ...this.#saved, ...change };
    sessionStorage.setItem(STORAGE_KEY, JSON.stringify(this.#saved));
  }
}
