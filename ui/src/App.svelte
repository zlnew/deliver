<script lang="ts">
  import { untrack } from 'svelte';
  import Backdrop from './components/Backdrop.svelte';
  import ConnectionNotice from './components/ConnectionNotice.svelte';
  import Header from './components/Header.svelte';
  import HelpDialog from './components/HelpDialog.svelte';
  import Marked from './components/Marked.svelte';
  import Far from './components/Far.svelte';
  import Nav from './components/Nav.svelte';
  import Nova from './components/Nova.svelte';
  import Page from './components/Page.svelte';
  import UpdateNotice from './components/UpdateNotice.svelte';
  import { connection } from './lib/connection.svelte.ts';
  import { light } from './lib/light.svelte.ts';
  import { arrive } from './lib/motion.ts';
  import { notice } from './lib/notice.svelte.ts';
  import { queries, useQuery } from './lib/query.svelte.ts';
  import { prepare, projectsQuery, specsQuery, waitingQuery } from './lib/resources.ts';
  import { VIEW_TITLE, href, router, sectionOf } from './lib/router.svelte.ts';
  import { session } from './lib/session.svelte.ts';
  import { focusTitle, toast } from './lib/ui.svelte.ts';
  import { starOf } from './lib/words.ts';
  import { updates } from './lib/updates.svelte.ts';
  import Beacons from './views/Beacons.svelte';
  import Horizon from './views/Horizon.svelte';
  import Plan from './views/Plan.svelte';
  import SignIn from './views/SignIn.svelte';
  import Sky from './views/Sky.svelte';
  import Stars from './views/Stars.svelte';
  import Task from './views/Task.svelte';

  /** As long as the service worker waits for the page itself. */
  const LATE_MS = 3000;
  const VIEW = { now: Sky, plans: Stars, records: Horizon, beacons: Beacons, plan: Plan, task: Task };

  const projects = useQuery(() => (session.locked ? null : projectsQuery()));
  const known = $derived(projects.current?.data ?? []);
  type Phase = 'signed-out' | 'loading' | 'offline' | 'failed' | 'no-projects' | 'unknown-project' | 'ready';
  /** One value decides what the whole screen is. An empty project list is its own state: the token
   *  was accepted, so it must never look like being signed out. */
  const phase = $derived.by((): Phase => {
    const q = projects.current;
    if (session.locked || !q) return 'signed-out';
    if (!q.data) return !q.error ? 'loading' : q.error.code === 'NETWORK' ? 'offline' : 'failed';
    if (!q.data.length) return 'no-projects';
    const { slug } = router.route;
    return slug === null ? 'loading' : q.data.some((p) => p.slug === slug) ? 'ready' : 'unknown-project';
  });
  router.prepare = (to) => (!session.locked && known.some((p) => p.slug === to.slug) ? prepare(to) : undefined);
  const slug = $derived(phase === 'ready' ? router.route.slug : null);
  const view = $derived(router.route.view);
  // Every other phase is a whole page that says what is going on.
  $effect(() => notice.follow(phase === 'ready'));
  /** The server takes the first request, but no answer comes. It is asked for up to 30 seconds more. */
  let late = $state(false);
  $effect(() => {
    if (phase !== 'loading') return undefined;
    const timer = setTimeout(() => (late = true), LATE_MS);
    return () => {
      clearTimeout(timer);
      late = false;
    };
  });
  /** For screen readers: each change once. Nothing is said while nothing was ever wrong: a slow start
   *  shows "Updating", but it is not an interruption. */
  let spoken = $state('');
  let interrupted = false;
  $effect(() => {
    const now = notice.shown;
    if (now ? now === 'Updating' && !interrupted : !interrupted) return;
    interrupted = now !== null;
    spoken = now === null ? 'Everything is up to date.' : { Updating: 'Updating.', Reconnecting: 'Reconnecting. You can still read this page.', Offline: 'You are offline. You can still read this page.', 'Out of date': 'This page may be out of date.' }[now];
  });
  /** Another plan, task or revision is another page. A requirement is only a place on one. */
  const revision = $derived(/^\d+$/.test(router.route.part ?? '') ? router.route.part : '');
  const page = $derived(phase === 'ready' ? [slug, view, view === 'records' ? '' : router.route.key, revision].join('/') : phase);
  const waits = useQuery(() => (slug ? waitingQuery(slug) : null));
  const waiting = $derived((waits.current?.data?.items.length ?? 0) + (waits.current?.data?.plans.length ?? 0) + (waits.current?.data?.questions.length ?? 0));

  $effect(() => {
    const first = known[0];
    if (router.route.slug === null && first) router.replace(href(first.slug, 'now'));
  });

  // One stream per project. Leaving a project aborts its requests and forgets its data. The session
  // is not touched.
  $effect(() => {
    const active = slug;
    if (!active) return;
    const disconnect = untrack(() => connection.connect(active));
    return () => {
      disconnect();
      queries.clear((key) => !key.startsWith(`${active}/`));
    };
  });

  // The last proof of a star came in while somebody watches, on whatever page. What happened while the
  // window was hidden or the line was down is old news.
  const specs = useQuery(() => (slug ? specsQuery(slug) : null));
  let dark = new Map<string, boolean>();
  let of: string | null = null;
  $effect(() => {
    const data = specs.current?.data;
    if (connection.status !== 'Live') of = null;
    if (!data || connection.status !== 'Live') return;
    const now = new Map(data.map((s) => [s.spec_key, starOf(s).kind !== 'bright']));
    const risen = of === slug && data.find((s) => dark.get(s.spec_key) && !now.get(s.spec_key));
    [dark, of] = [now, slug];
    if (!risen || document.hidden) return;
    light.nova = { key: risen.spec_key, title: risen.title };
    // It says more than the short message about the same yes.
    toast.text = '';
  });

  let helping = $state(false);
  $effect(() => {
    if (session.locked) helping = false;
  });

  // A server that is replaced drops the stream. So a stream that is back is the time to look.
  $effect(() => {
    if (connection.status === 'Live') updates.check();
  });

  let shownPage = '';
  $effect(() => {
    const section = sectionOf(view);
    document.title = phase === 'ready' && section ? `${waiting ? `(${waiting}) ` : ''}${view === section ? VIEW_TITLE[section] : router.route.key}, NovaLit` : 'NovaLit';
    // The first paint keeps focus where the browser put it.
    if (shownPage && shownPage !== 'loading' && shownPage !== page) {
      scrollTo(0, 0);
      if (!helping) void focusTitle();
    }
    shownPage = page;
  });

  function keydown(e: KeyboardEvent): void {
    const target = e.target instanceof HTMLElement ? e.target : null;
    if (e.key !== '?' || document.querySelector('dialog[open]') || target?.closest('input, textarea, select, [contenteditable]')) return;
    e.preventDefault();
    helping = true;
  }
</script>

<svelte:window onkeydown={keydown} />

{#snippet again(idle: string, running: string)}
  <p class="calm"><button class="primary" onclick={() => projects.current?.refresh()} disabled={projects.current?.fetching}>{projects.current?.fetching ? running : idle}</button></p>
{/snippet}

<Backdrop />
<div class="app" data-connection={phase === 'ready' && connection.status === 'Live' && !notice.shown ? 'healthy' : undefined}>
  <Header projects={phase === 'signed-out' ? [] : known} {slug} onhelp={() => (helping = true)} />
  {#if slug}<Nav {slug} view={router.next.view} {waiting} />{/if}
  <main class={{ low: slug !== null }}>
    {#key page}
      <div in:arrive>
        {#if phase === 'ready' && view && slug}
          {const Current = $derived(VIEW[view])}
          <Current {slug} />
        {:else if phase === 'ready' && slug}
          <Page title="Empty space" lead="Nothing is here, or it belongs to another galaxy.">
            <p class="calm"><a class="button primary" href={href(slug, 'now')}>Return to the sky</a></p>
          </Page>
        {:else if phase === 'signed-out'}
          <SignIn />
        {:else if phase === 'loading'}
          {#if late}<Page title="It is very quiet" lead="No answer from the other side yet. NovaLit keeps listening." />{/if}
          {#if late || projects.current?.slow}<Far />{/if}
        {:else if phase === 'offline'}
          <Page title="You are out of reach" lead="No light comes through. Check your connection, then reach out again.">
            {@render again('Reach out again', 'Reaching out…')}
          </Page>
        {:else if phase === 'failed'}
          <Page title="The sky stays black">
            <p class="calm" role="alert">{projects.current?.error?.message} Nothing was changed. Wait a moment and look again. If it stays black, tell the person who gave you the key.</p>
            {@render again('Look again', 'Looking…')}
          </Page>
        {:else if phase === 'no-projects'}
          <Page title="Before the first galaxy" lead="A galaxy is a project. This command, where NovaLit runs, makes the first one:">
            <!-- svelte-ignore a11y_no_noninteractive_tabindex -->
            <pre tabindex="0" aria-label="The command"><code>novalit project create billing --name "Payments"</code></pre>
            {@render again('Look again', 'Looking…')}
          </Page>
        {:else}
          <Page title="No such galaxy">
            <p class="calm">You looked for a galaxy called “<Marked text={router.route.slug ?? ''} />”, and there is none with that name. It may have another name now, or the link has a typing mistake.</p>
            <p class="calm"><a class="button primary" href={href(known[0]!.slug, 'now')}>Fly to {known[0]!.name}</a></p>
          </Page>
        {/if}
      </div>
    {/key}
  </main>
  <!-- Messages lie over the page, so nothing under them moves. -->
  <div class="over"><ConnectionNotice /><UpdateNotice /></div>
</div>

<Nova />
{#if helping}<HelpDialog onclose={() => (helping = false)} />{/if}
<p class="sr" aria-live="polite" data-spoken>{spoken}</p>
<div class="toast" role="status">{#if toast.text}<p in:arrive>{toast.text}</p>{/if}</div>

<style>
  /* As wide as the window, so that the map can be too. What is in it is at most 1040px wide. */
  main { --free: calc((100% - 1040px) / 2); padding: 30px max(var(--side), var(--free), env(safe-area-inset-right)) 60px max(var(--side), var(--free), env(safe-area-inset-left)); }
  main.low { padding-bottom: 150px; }
  main :global(.calm) { margin-top: 24px; max-width: 62ch; color: var(--dim); }
  .over { position: fixed; z-index: 7; inset: auto 0 calc(84px + env(safe-area-inset-bottom)); padding: 0 12px; display: grid; grid-template-columns: minmax(0, 1fr); gap: 8px; justify-items: center; pointer-events: none; }
  .toast { position: fixed; z-index: 9; inset: auto 0 calc(92px + env(safe-area-inset-bottom)); display: grid; justify-items: center; padding: 0 20px; pointer-events: none; }
  .toast p { background: radial-gradient(closest-side, var(--bg) 70%, transparent); color: var(--lit); font-size: 1rem; font-weight: 540; padding: 22px 48px !important; text-align: center; }
  @media (min-width: 900px) {
    .toast { inset: 72px 0 auto; }
    main { padding-top: 64px; }
    .over { inset: 80px 0 auto; }
  }
</style>
