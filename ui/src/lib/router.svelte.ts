export const VIEWS = ['now', 'plans', 'records', 'beacons'] as const;
export type View = (typeof VIEWS)[number];
/** The names in the menu. The addresses say what is there in plain words. */
export const VIEW_TITLE: Record<View, string> = { now: 'Sky', plans: 'Stars', records: 'Horizon', beacons: 'Beacons' };

/** `#/billing/plans` */
export interface Route {
  slug: string | null;
  /** Null when there is no such page. */
  view: View | null;
}

function parse(hash: string): Route {
  const [slug = null, name = 'now', ...rest] = hash.replace(/^#\/?/, '').split('/').filter(Boolean).map((part) => {
    try {
      return decodeURIComponent(part);
    } catch {
      return part;
    }
  });
  return { slug, view: rest.length ? null : (VIEWS.find((v) => v === name) ?? null) };
}

export const href = (slug: string, view: View): string => `#/${encodeURIComponent(slug)}/${view}`;

class Router {
  route = $state.raw<Route>(parse(location.hash));

  constructor() {
    addEventListener('hashchange', () => (this.route = parse(location.hash)));
  }
  /** The address without a project becomes the one with it, and leaves no step in the history. */
  replace(to: string): void {
    history.replaceState(null, '', to);
    this.route = parse(to);
  }
}
export const router = new Router();
