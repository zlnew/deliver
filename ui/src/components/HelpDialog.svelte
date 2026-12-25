<script lang="ts">
  import { session } from '../lib/session.svelte.ts';
  import Dialog from './Dialog.svelte';
  import Hole from './Hole.svelte';
  import Icon from './Icon.svelte';
  import Star from './Star.svelte';

  /** What the words of the picture mean. */
  let { onclose }: { onclose: () => void } = $props();
  function signOut(): void {
    onclose();
    session.signOut();
  }
</script>

{#snippet word(name: string, means: string, text: string)}
  <span><b>{name}</b> <span class="means">= {means}</span><br /><small>{text}</small></span>
{/snippet}

<Dialog title="Only proof gives light" {onclose}>
  <p>Anybody can say “done”, but a word gives no light. So everything here starts dark.</p>
  <ul>
    <li><Star draft proof={[]} />{@render word('Nebula', 'a draft plan', 'Something could be born here. You decide.')}</li>
    <li><Star proof={['none', 'none', 'none', 'none']} />{@render word('Dead star', 'a plan, nothing proven', 'Only words so far.')}</li>
    <li><Star proof={['proven', 'none', 'failed', 'proven']} />{@render word('Dim star', 'a plan, partly proven', 'Each proof gives it more light.')}</li>
    <li><Star proof={['proven', 'proven', 'proven', 'proven']} />{@render word('Bright star', 'a plan, all proven', 'Nothing is left to believe. It falls past the horizon.')}</li>
    <li><i class="ball"></i>{@render word('Dark planet', 'a requirement without proof', 'Said, not shown.')}</li>
    <li><i class="ball proven"></i>{@render word('Lit planet', 'a proven requirement', 'No open mission touches it, and the last one passed.')}</li>
    <li><i class="ball failed"></i>{@render word('Eclipsed planet', 'the proof failed', 'Something stands in the light.')}</li>
    <li><i class="ball small"></i>{@render word('Mission', 'a task', 'Somebody tries to bring light to a planet.')}</li>
    <li><i class="ball small launch"></i>{@render word('Launch', 'one exact version of the work', 'A new launch starts in the dark again.')}</li>
    <li><i class="hole"><Hole radius={6.5} /></i>{@render word('Landing', 'the task is complete', 'It crossed the event horizon. The past does not change.')}</li>
    <li><svg class="eyes" viewBox="0 0 44 44" aria-hidden="true"><path d="M27 4Q23.200 22 17 40Q20.800 22 27 4Z" /><circle cx="22" cy="22" r="3.2" /></svg>{@render word('Your eyes', 'a yes only you can give', 'Some light only you can see.')}</li>
    <li><i class="wave"><Icon name="beacons" size={26} /></i>{@render word('Beacon', 'a webhook', 'It tells your other tools. A message is a pulse.')}</li>
  </ul>
  <p>Deliver has no light of its own. It never does the work, and it never makes the proof. It only looks if the light is there.</p>
  <div class="acts"><button class="primary" onclick={onclose}>Close</button>{#if session.signedIn}<button onclick={signOut}>Sign out</button>{/if}</div>
</Dialog>

<style>
  ul { display: grid; gap: 12px; margin: 18px 0; }
  li { display: grid; grid-template-columns: 56px minmax(0, 1fr); gap: 14px; align-items: center; }
  li > :first-child { justify-self: center; }
  li > :global(svg:first-child) { margin: -6px 0; }
  .means, .wave { color: var(--gold); }
  .ball { width: 12px; height: 12px; border-radius: 50%; border: 1.2px solid var(--dim); }
  .ball.small { width: 8px; height: 8px; }
  .proven { background: var(--lit); border-color: var(--lit); box-shadow: 0 0 9px 1px rgba(255, 226, 160, .5); }
  .failed { background: var(--red); border-color: var(--red); box-shadow: 0 0 9px 1px rgba(217, 107, 98, .45); }
  .launch { background: #a89a74; border-color: #a89a74; }
  .hole { margin: 0 -3px; }
  .eyes { width: 44px; height: 44px; fill: #fff8e6; background: radial-gradient(circle, rgba(255, 226, 160, .17), transparent 34%); }
</style>
