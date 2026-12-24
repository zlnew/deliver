export const VIEWS = ['attention', 'specs', 'tasks', 'ledger', 'pulse'] as const;
export type View = (typeof VIEWS)[number];
/** Plain names. The addresses keep the names from the design pack, so old links still work. */
export const VIEW_TITLE: Record<View, string> = {
  attention: 'Review', specs: 'Specs', tasks: 'Tasks', ledger: 'Records', pulse: 'Overview',
};

/** `#/billing/tasks/TASK-001?state=READY` */
export interface Route {
  slug: string | null;
  view: View;
  /** Rest of the path: a selected key, or a tab and then a key. */
  path: string[];
  params: Record<string, string>;
}

const isView = (s: string | undefined): s is View => VIEWS.some((v) => v === s);

function parse(hash: string): Route {
  const [path = '', search = ''] = hash.replace(/^#\/?/, '').split('?');
  const [slug, view, ...rest] = path.split('/').filter(Boolean).map((part) => {
    try {
      return decodeURIComponent(part);
    } catch {
      return part;
    }
  });
  return { slug: slug ?? null, view: isView(view) ? view : 'attention', path: rest, params: Object.fromEntries(new URLSearchParams(search)) };
}

export function href(slug: string, view: View, path: string[] = [], params: Record<string, string> = {}): string {
  const set = Object.entries(params).filter(([, v]) => v !== '');
  const search = set.length ? `?${new URLSearchParams(set)}` : '';
  return `#/${[slug, view, ...path].map(encodeURIComponent).join('/')}${search}`;
}

class Router {
  route = $state.raw<Route>(parse(location.hash));
  #hash = location.hash;
  #previous: string | null = null;

  constructor() {
    addEventListener('hashchange', () => this.#sync());
  }
  #sync(): void {
    if (location.hash === this.#hash) return;
    this.#previous = this.#hash;
    this.#hash = location.hash;
    this.route = parse(location.hash);
  }

  go(to: string, { replace = false } = {}): void {
    if (to === location.hash) return;
    if (replace) {
      history.replaceState(null, '', to);
      this.#hash = to;
      this.route = parse(to);
    } else {
      history.pushState(null, '', to);
      this.#sync();
    }
  }
  /** Changes filters in place: typing in a search box must not fill the back stack. */
  setParams(params: Record<string, string>): void {
    const { slug, view, path } = this.route;
    if (slug) this.go(href(slug, view, path, { ...this.route.params, ...params }), { replace: true });
  }
  /** Leaves a detail page. Uses the browser's own back step when that is where we came from, so the
   *  phone back button and the on-screen Back button agree. */
  back(to: string): void {
    if (this.#previous === to) history.back();
    else this.go(to, { replace: true });
  }
}
export const router = new Router();
