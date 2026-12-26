/** The pages in the menu. */
export const VIEWS = ['now', 'plans', 'records', 'beacons'] as const;
/** One plan and one task have a page too. They belong to the stars. */
export type View = (typeof VIEWS)[number] | 'plan' | 'task';
/** The names in the menu. The addresses say what is there in plain words. */
export const VIEW_TITLE: Record<(typeof VIEWS)[number], string> = { now: 'Sky', plans: 'Stars', records: 'Horizon', beacons: 'Beacons' };
export const sectionOf = (view: View | null): (typeof VIEWS)[number] | null => (view === 'plan' || view === 'task' ? 'plans' : view);

/** `#/billing/plans`, `#/billing/plan/SPEC-001/REQ-002`, `#/billing/task/TASK-001`, `#/billing/records/GRT-001` */
export interface Route {
  slug: string | null;
  /** Null when there is no such page. */
  view: View | null;
  key: string | null;
  /** For a plan: a requirement to go to, or the number of a revision. */
  part: string | null;
}

/** What may stand behind the name of a page. */
const SHAPE: Record<View, RegExp> = { now: /^$/, plans: /^$/, beacons: /^$/, records: /^(GRT-\d+)?$/, plan: /^SPEC-\d+(\/(REQ-\d+|\d+))?$/, task: /^TASK-\d+$/ };
function parse(hash: string): Route {
  const [slug = null, name = 'now', ...rest] = hash.replace(/^#\/?/, '').split('/').filter(Boolean).map((part) => {
    try {
      return decodeURIComponent(part);
    } catch {
      return part;
    }
  });
  const view = Object.hasOwn(SHAPE, name) && SHAPE[name as View].test(rest.join('/')) ? (name as View) : null;
  return { slug, view, key: (view && rest[0]) ?? null, part: (view && rest[1]) ?? null };
}

export const href = (slug: string, view: View, ...parts: (string | number)[]): string => `#/${[slug, view, ...parts].map(encodeURIComponent).join('/')}`;

/** A page waits this long for what is on it, and the one before stays. So a page comes whole, not in pieces. */
const HOLD_MS = 400;
class Router {
  /** The page that is shown. */
  route = $state.raw<Route>(parse(location.hash));
  /** The page that somebody asked for. The menu shows it at once. */
  next = $state.raw<Route>(this.route);
  /** Gets what a page needs. */
  prepare: ((to: Route) => Promise<unknown> | undefined) | null = null;

  constructor() {
    addEventListener('hashchange', () => void this.#go(parse(location.hash)));
    // Between a finger that comes down and one that goes up is a tenth of a second.
    addEventListener('pointerdown', (e) => {
      const link = e.target instanceof Element ? e.target.closest('a[href^="#/"]') : null;
      if (link) void this.prepare?.(parse(link.getAttribute('href')!));
    }, { passive: true });
  }
  async #go(to: Route): Promise<void> {
    this.next = to;
    const ready = this.prepare?.(to);
    if (ready) await Promise.race([ready, new Promise((done) => setTimeout(done, HOLD_MS))]);
    if (this.next === to) this.route = to;
  }
  /** The address without a project becomes the one with it, and leaves no step in the history. */
  replace(to: string): void {
    history.replaceState(null, '', to);
    this.route = this.next = parse(to);
  }
}
export const router = new Router();
