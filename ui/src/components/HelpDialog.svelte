<script lang="ts">
  import { session } from '../lib/session.svelte.ts';
  import Dialog from './Dialog.svelte';
  import Laws from './Laws.svelte';
  import Sigil from './Sigil.svelte';
  import type { ComponentProps } from 'svelte';
  import Sign from './Sign.svelte';

  /** What NovaLit believes, and what its words mean. */
  let { onclose }: { onclose: () => void } = $props();
  const THINGS: [ComponentProps<typeof Sigil>['of'] | 'probe', number, string, string, string][] = [
    ['star', .42, 'Star', 'a plan', 'Born dark, as a nebula. You give it your light, shape it again, or let it fade. Every signal feeds it. The last one makes it a nova, and then it stays and shines.'],
    ['planet', 1, 'Planet', 'one thing you asked for', 'It was always there. Light only shows it.'],
    ['probe', 0, 'Probe', 'a task', 'Sent into the dark to bring light back. Each launch is one exact version of the work.'],
    ['signal', 1, 'Signal', 'a proof', 'The only thing that carries light. Some signals only your own eyes can see.'],
    ['horizon', 0, 'Horizon', 'the record', 'What crosses it is the past. Not even you can change it.'],
    ['beacon', 0, 'Beacon', 'your own command', 'It calls out when your sky changes. It does not know who hears it.'],
  ];
  function signOut(): void {
    onclose();
    session.signOut();
  }
</script>

<Dialog title="“Done” is a word. Proof is light." {onclose} sky>
  <p>People once saw a new star and called it a nova. But it was never new. It was there all the time, gathering in the dark, until it could shine. Work is like that. NovaLit shows you the moment it gives light.</p>
  <h3>Six laws</h3>
  <Laws />
  <h3>What you see in the sky</h3>
  <dl>
    {#each THINGS as [of, lit, name, means, text] (name)}<div>{#if of === 'probe'}<Sign glow="dark" size={56} />{:else}<Sigil {of} {lit} size={60} />{/if}<dt>{name} <span>{means}</span></dt><dd>{text}</dd></div>{/each}
  </dl>
  <h3>Four lights</h3>
  <ul>
    <li><Sign glow="dark" /><b>Dark</b><small>Said, not shown</small></li>
    <li><Sign glow="eyes" /><b>First light</b><small>Waits for your eyes</small></li>
    <li><Sign glow="eclipsed" /><b>Eclipsed</b><small>The proof failed</small></li>
    <li><Sign glow="lit" /><b>Lit</b><small>Shown</small></li>
  </ul>
  <div class="acts"><button onclick={onclose}>Return to the sky</button>{#if session.signedIn}<button class="flat" onclick={signOut}>Close your eyes<span class="sr">, sign out</span></button>{/if}</div>
</Dialog>

<style>
  dl { display: grid; gap: 26px 48px; }
  dl div { display: grid; grid-template-columns: 60px minmax(0, 1fr); gap: 2px 18px; align-content: center; }
  dl :global(svg) { grid-row: 1 / 3; align-self: center; }
  dt { align-self: end; font-size: 1.125rem; font-weight: 560; }
  dt span { margin-left: 6px; color: var(--dim); font-size: .9375rem; font-weight: 400; }
  dd { color: var(--dim); font-size: .9375rem; line-height: 1.45; }
  h3 { margin: 48px 0 20px; font-size: 1.375rem; font-weight: 560; letter-spacing: -.015em; }
  ul { display: grid; grid-template-columns: repeat(4, minmax(0, 1fr)); gap: 14px; }
  .acts { margin-top: 44px; }
  li { display: grid; justify-items: center; align-content: start; gap: 2px; text-align: center; }
  li b { margin-top: 4px; }
  li small { font-size: .875rem; line-height: 1.4; }
  @media (min-width: 680px) { dl { grid-template-columns: 1fr 1fr; } }
</style>
