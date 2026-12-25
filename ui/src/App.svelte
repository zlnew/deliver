<script lang="ts">
  import { untrack } from 'svelte';
  import Backdrop from './components/Backdrop.svelte';
  import ConnectionNotice from './components/ConnectionNotice.svelte';
  import Header from './components/Header.svelte';
  import HelpDialog from './components/HelpDialog.svelte';
  import Marked from './components/Marked.svelte';
  import Nav from './components/Nav.svelte';
  import Page from './components/Page.svelte';
  import UpdateNotice from './components/UpdateNotice.svelte';
  import { connection } from './lib/connection.svelte.ts';
  import { arrive } from './lib/motion.ts';
  import { notice } from './lib/notice.svelte.ts';
  import { queries, useQuery } from './lib/query.svelte.ts';
  import { projectsQuery, waitingQuery } from './lib/resources.ts';
  import { VIEW_TITLE, href, router, sectionOf } from './lib/router.svelte.ts';
  import { session } from './lib/session.svelte.ts';
  import { focusTitle, toast } from './lib/ui.svelte.ts';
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
  const waiting = $derived((waits.current?.data?.items.length ?? 0) + (waits.current?.data?.plans.length ?? 0));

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
    document.title = phase === 'ready' && section ? `${waiting ? `(${waiting}) ` : ''}${view === section ? VIEW_TITLE[section] : router.route.key}, Deliver` : 'Deliver';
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
  {#if slug}<Nav {slug} {view} {waiting} />{/if}
  <main class={{ low: slug !== null }}>
    {#key page}
      <div in:arrive={{ y: 8 }}>
        {#if phase === 'ready' && view && slug}
          {const Current = $derived(VIEW[view])}
          <Current {slug} />
        {:else if phase === 'ready' && slug}
          <Page title="Empty space" lead="This page does not exist, or it is in another project.">
            <p class="calm"><a class="button primary" href={href(slug, 'now')}>Back to your sky</a></p>
          </Page>
        {:else if phase === 'signed-out'}
          <SignIn />
        {:else if phase === 'loading'}
          {#if late}<Page title="The server does not answer yet" lead="Deliver waits a little longer for it." />
          {:else if projects.current?.slow}<p class="dim" aria-busy="true">Loading…</p>{/if}
        {:else if phase === 'offline'}
          <Page title="You are offline" lead="Deliver cannot be reached. Check your connection, then try again.">
            {@render again('Reconnect', 'Trying…')}
          </Page>
        {:else if phase === 'failed'}
          <Page title="Your projects did not load">
            <p class="calm" role="alert">{projects.current?.error?.message} Nothing was changed. Wait a moment and try again. If it keeps happening, tell the person who gave you access.</p>
            {@render again('Try again', 'Trying…')}
          </Page>
        {:else if phase === 'no-projects'}
          <Page title="No projects yet" lead="Make the first one with a command, where Deliver runs:">
            <!-- svelte-ignore a11y_no_noninteractive_tabindex -->
            <pre tabindex="0" aria-label="The command"><code>deliver project create billing --name "Payments"</code></pre>
            {@render again('Look again', 'Looking…')}
          </Page>
        {:else}
          <Page title="Project not found">
            <p class="calm">The address asks for a project called “<Marked text={router.route.slug ?? ''} />”, and there is none with that name. It may have been renamed, or the link has a typing mistake.</p>
            <p class="calm"><a class="button primary" href={href(known[0]!.slug, 'now')}>Open {known[0]!.name}</a></p>
          </Page>
        {/if}
      </div>
    {/key}
  </main>
  <!-- Messages lie over the page, so nothing under them moves. -->
  <div class="over"><ConnectionNotice /><UpdateNotice /></div>
</div>

{#if helping}<HelpDialog onclose={() => (helping = false)} />{/if}
<p class="sr" aria-live="polite" data-spoken>{spoken}</p>
<div class="toast" role="status">{#if toast.text}<p in:arrive={{ y: 8 }}>{toast.text}</p>{/if}</div>

<style>
  /* As wide as the window, so that the map can be too. What is in it is at most 1040px wide. */
  main { --free: calc((100% - 1040px) / 2); padding: 30px max(var(--side), var(--free), env(safe-area-inset-right)) 60px max(var(--side), var(--free), env(safe-area-inset-left)); }
  main.low { padding-bottom: 130px; }
  main :global(.calm) { margin-top: 24px; max-width: 62ch; color: var(--dim); }
  .over { position: fixed; z-index: 7; inset: auto 0 calc(84px + env(safe-area-inset-bottom)); padding: 0 12px; display: grid; grid-template-columns: minmax(0, 1fr); gap: 8px; justify-items: center; pointer-events: none; }
  .toast { position: fixed; z-index: 9; inset: auto 0 calc(92px + env(safe-area-inset-bottom)); display: grid; justify-items: center; padding: 0 20px; pointer-events: none; }
  .toast p { padding: 10px 16px; border-radius: 8px; background: var(--ink); color: var(--on); font-size: .9375rem; font-weight: 540; }
  @media (min-width: 900px) {
    .toast { inset: 72px 0 auto; }
    main { padding-top: 64px; }
    .over { inset: 80px 0 auto; }
  }
</style>
