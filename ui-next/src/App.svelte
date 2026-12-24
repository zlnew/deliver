<script lang="ts">
  import { untrack } from 'svelte';
  import CodeView from './components/CodeView.svelte';
  import ConnectionDialog from './components/ConnectionDialog.svelte';
  import ConnectionNotice from './components/ConnectionNotice.svelte';
  import GuideDialog from './components/GuideDialog.svelte';
  import Header from './components/Header.svelte';
  import HelpDialog from './components/HelpDialog.svelte';
  import Nav from './components/Nav.svelte';
  import OfflineCopy from './components/OfflineCopy.svelte';
  import Pane from './components/Pane.svelte';
  import ProjectSwitcher from './components/ProjectSwitcher.svelte';
  import Skeleton from './components/Skeleton.svelte';
  import Toasts from './components/Toasts.svelte';
  import UpdateNotice from './components/UpdateNotice.svelte';
  import { connection } from './lib/connection.svelte.ts';
  import { label } from './lib/copy.ts';
  import { arrive, leave } from './lib/motion.ts';
  import { notice } from './lib/notice.svelte.ts';
  import { forgetTexts } from './lib/preview.ts';
  import { queries, useQuery } from './lib/query.svelte.ts';
  import { projectQuery, projectsQuery, tasksQuery } from './lib/resources.ts';
  import { VIEWS, VIEW_TITLE, href, router } from './lib/router.svelte.ts';
  import { session } from './lib/session.svelte.ts';
  import { snapshots } from './lib/snapshots.ts';
  import { updates } from './lib/updates.svelte.ts';
  import { PAGE_HEADING, focusOn, guide, notes, overlay, pendingDecisions } from './lib/ui.svelte.ts';
  import Attention from './views/Attention.svelte';
  import Ledger from './views/Ledger.svelte';
  import Message from './views/Message.svelte';
  import Pulse from './views/Pulse.svelte';
  import SignIn from './views/SignIn.svelte';
  import Specs from './views/Specs.svelte';
  import Tasks from './views/Tasks.svelte';

  /** As long as the service worker waits for the page itself. */
  const LATE_MS = 3000;
  const VIEW = { attention: Attention, specs: Specs, tasks: Tasks, ledger: Ledger, pulse: Pulse };

  const projects = useQuery(() => (session.locked ? null : projectsQuery()));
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
  const project = useQuery(() => (slug ? projectQuery(slug) : null));
  /** The project list already has the name and the counts, so the shell never waits for them. */
  const listed = $derived(projects.current?.data?.find((p) => p.slug === slug));
  const name = $derived(project.current?.data?.name ?? listed?.name ?? slug);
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
  /** Whose saved list was picked for this start. Forgotten when a project opens: from then on other lists are saved. */
  let chosen = $state<string | null>(null);
  $effect(() => {
    if (phase === 'ready') chosen = null;
  });
  /** For screen readers: each change once. Nothing is said while nothing was ever wrong: a slow start
   *  shows "Updating", but it is not an interruption. */
  let spoken = $state('');
  let interrupted = false;
  $effect(() => {
    const now = notice.shown;
    if (now ? now === 'Updating' && !interrupted : !interrupted) return;
    interrupted = now !== null;
    spoken = now === null ? 'Everything is up to date.' : { Updating: 'Updating.', Reconnecting: 'Reconnecting. You can read, but not decide.', Offline: 'Offline. You can read what is saved, but not decide.', 'Out of date': 'This page may be out of date.' }[now];
  });
  const page = $derived(phase === 'ready' ? `${slug}/${view}` : phase);

  $effect(() => {
    const first = projects.current?.data?.[0];
    if (router.route.slug === null && first) router.go(href(first.slug, 'attention'), { replace: true });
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
      forgetTexts();
    };
  });
  $effect(() => {
    if (session.locked) {
      overlay.current = null;
      pendingDecisions.clear();
      notes.clear();
    }
  });

  // The first visit starts with the short guide, once the page behind it is there.
  $effect(() => {
    if (phase === 'ready' && !guide.seen && untrack(() => overlay.current) === null) overlay.current = 'guide';
  });

  // A server that is replaced drops the stream. So a stream that is back is the time to look.
  $effect(() => {
    if (connection.status === 'Live') updates.check();
  });

  // Offline copy: only when the server asks for no token.
  const copied = useQuery(() => (slug && phase === 'ready' && !session.signedIn ? tasksQuery(slug) : null));
  $effect(() => {
    const tasks = copied.current;
    if (slug && tasks?.data && connection.status === 'Live') void snapshots.save({ slug, syncedAt: Date.now(), rows: tasks.data.map((t) => ({ key: t.task_key, title: t.title, state: label(t.state) })) });
  });

  let shownPage = '';
  $effect(() => {
    document.title = phase === 'ready' ? `${VIEW_TITLE[view]} · ${name} · Deliver` : 'Deliver';
    // The first paint keeps focus where the browser put it.
    if (shownPage && shownPage !== 'loading' && shownPage !== page && !overlay.current) void focusOn(PAGE_HEADING);
    shownPage = page;
  });

  function keydown(e: KeyboardEvent): void {
    const target = e.target instanceof HTMLElement ? e.target : null;
    if (document.querySelector('dialog[open]') || target?.closest('input, textarea, select, [contenteditable]')) return;
    if (e.key === '?') overlay.help();
    if (!slug) return;
    const key = e.key.toLowerCase();
    if ((!e.altKey && (e.ctrlKey || e.metaKey) && key === 'k') || (!e.altKey && !e.ctrlKey && !e.metaKey && key === 'p')) {
      e.preventDefault();
      overlay.current = 'projects';
    }
    const next = VIEWS[Number(e.key) - 1];
    if (e.altKey && next) {
      e.preventDefault();
      router.go(href(slug, next));
    }
  }
</script>

<svelte:window onkeydown={keydown} />

<div class={['app', { plain: phase === 'signed-out' }]} data-connection={phase === 'ready' && connection.status === 'Live' && !notice.shown ? 'healthy' : undefined}>
  <Header project={slug ? name : phase === 'unknown-project' ? 'Projects' : null} />
  <div class="stage">
    <main>
      {#key page}
        <div class="page" in:arrive={{ y: 6 }} out:leave>
          {#if phase === 'ready' && slug}
            {const Current = $derived(VIEW[view])}
            <Current {slug} />
          {:else if phase === 'signed-out'}
            <SignIn />
          {:else if phase === 'loading'}
            {#snippet skeleton()}<div class={['waiting', { shown: projects.current?.slow }]} aria-busy="true"><Skeleton shape="rows" /></div>{/snippet}
            <Pane name="loading"><div class="intro"><h1 tabindex="-1">{VIEW_TITLE[view]}</h1></div>{#if late}<OfflineCopy {skeleton} bind:chosen />{:else}{@render skeleton()}{/if}</Pane>
          {:else if phase === 'offline'}
            <Pane name="offline"><h1 tabindex="-1">{VIEW_TITLE[view]}</h1><OfflineCopy bind:chosen onretry={() => projects.current?.refresh()} /></Pane>
          {:else if phase === 'failed'}
            <Message name="failed" title="Deliver">
              <h2>Could not load your projects</h2>
              <p role="alert">{projects.current?.error?.message} Nothing was changed. Wait a moment and try again. If it keeps happening, tell the person who gave you access.</p>
              <div><button class="primary" onclick={() => projects.current?.refresh()} disabled={projects.current?.fetching}>{projects.current?.fetching ? 'Trying…' : 'Try again'}</button></div>
            </Message>
          {:else if phase === 'no-projects'}
            <Message name="no-projects" title="No projects yet">
              <p>You are signed in, and there is nothing to show yet. The first project is made with a typed command, on the computer where Deliver runs.</p>
              <CodeView language="text" what="the command" caption="Makes a project with the name Payments" text={'deliver project create billing --name "Payments"'} />
              <div class="row"><button class="primary" onclick={() => projects.current?.refresh()} disabled={projects.current?.fetching}>{projects.current?.fetching ? 'Looking…' : 'Look again'}</button></div>
            </Message>
          {:else}
            <Message name="unknown" title="Project not found">
              <p>The address asks for a project called “{router.route.slug}”, and there is none with that name. It may have been renamed, or the link has a typing mistake.</p>
              <div><button class="primary" onclick={() => (overlay.current = 'projects')}>Choose a project</button></div>
            </Message>
          {/if}
        </div>
      {/key}
    </main>
    <div class="over"><ConnectionNotice /><UpdateNotice /><Toasts /></div>
  </div>
  {#if phase !== 'signed-out'}<Nav {slug} project={project.current?.data ?? listed} />{/if}
</div>

{#if overlay.current === 'projects'}
  <ProjectSwitcher slug={router.route.slug ?? ''} />
{:else if overlay.current === 'connection'}
  <ConnectionDialog />
{:else if overlay.current === 'help'}
  <HelpDialog />
{:else if overlay.current === 'guide'}
  <GuideDialog />
{/if}
<p class="sr" aria-live="polite" data-spoken>{spoken}</p>

<style>
  .app {
    display: grid; height: 100dvh; grid-template: "head" auto "body" minmax(0, 1fr) "nav" auto / minmax(0, 1fr);
    /* Header and bar ask how much room there is for the text size in use. */
    container: app / inline-size;
  }
  .stage { grid-area: body; position: relative; display: grid; grid-template-rows: minmax(0, 1fr); min-height: 0; }
  /* Messages lie over the page, at the top, so they never cover the buttons at the bottom edge. */
  .over { position: absolute; z-index: 5; inset: 0 0 auto; padding: var(--sp2) var(--pad); display: grid; grid-template-columns: minmax(0, 1fr); gap: var(--sp2); justify-items: center; pointer-events: none; }
  main { display: grid; min-height: 0; overflow: hidden; grid-template: minmax(0, 1fr) / minmax(0, 1fr); padding: 0 env(safe-area-inset-right) 0 env(safe-area-inset-left); }
  /* Old and new page share one cell while they swap. */
  .page { grid-area: 1 / 1; display: grid; min-height: 0; grid-template: minmax(0, 1fr) / minmax(0, 1fr); }
  .intro { min-height: 44px; display: flex; align-items: center; }
  .waiting { opacity: 0; }
  .shown { opacity: 1; transition: opacity var(--t-base); }
  @media (max-height: 480px) and (min-width: 560px) and (max-width: 1023px) {
    .app { grid-template: "head head" auto "nav body" minmax(0, 1fr) / 4.75rem minmax(0, 1fr); }
  }
  @media (min-width: 1024px) {
    .app { grid-template: "head body" auto "nav body" minmax(0, 1fr) / 208px minmax(0, 1fr); }
  }
  /* Signed out there is nowhere to navigate, so there is no bar. */
  .app.plain { grid-template: "head" auto "body" minmax(0, 1fr) / minmax(0, 1fr); }
</style>
