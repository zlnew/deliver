<script lang="ts">
  import { client } from '../lib/client.ts';
  import { settle } from '../lib/motion.ts';
  import { focusOn, guide, overlay } from '../lib/ui.svelte.ts';
  import Dialog from './Dialog.svelte';
  import Flow from './Flow.svelte';
  import Icon from './Icon.svelte';
  import Stamp from './Stamp.svelte';

  /** Four short steps, once. Skippable from every step, and always back under Help. */
  const TITLES = ['Welcome to Deliver', 'Start with Review', 'You decide, then confirm', 'Look up any word'];
  let step = $state(0);
  const last = $derived(step === TITLES.length - 1);
  function finish(): void {
    guide.done();
    overlay.current = null;
  }
  function go(to: number): void {
    step = to;
    void focusOn('dialog h2');
  }
  const CHOICES: [string, string][] = [
    ['Approve and finish', 'The work is good.'], ['Ask for changes', 'The agent works on it again.'],
    ['Reject the work', 'The task closes for good.'],
  ];
</script>

<Dialog title={TITLES[step] ?? ''} eyebrow="Step {step + 1} of {TITLES.length}" onclose={finish} minHeight="min(560px, 88dvh)">
  {#key step}
    <div class="stack step" in:settle>
      {#if step === 0}
        <p>AI agents do the work. Deliver checks it, and asks you when a person has to decide.</p>
        <Flow />
        {#if client.demoToken}<p class="dim">This is a demo with made-up data. Try everything, you cannot break anything.</p>{/if}
      {:else if step === 1}
        <p><strong>Review</strong> lists the work that is waiting for you. The label says why it stopped.</p>
        <div class="well stack sample">
          <div class="spread"><strong>Stop refunds over the limit</strong><Stamp code="GATE_FAILED" /></div>
          <p class="dim">A check found a problem. You decide what happens next.</p>
        </div>
        <div class="well stack sample">
          <div class="spread"><strong>Set midnight cutoff</strong><Stamp code="AMBIGUITY_FLAGGED" /></div>
          <p class="dim">The agent needs an answer before it can go on.</p>
        </div>
        <p>An empty list is good news: nothing needs you.</p>
      {:else if step === 2}
        <p>Open an item to see why it stopped and what the checks found. Then choose:</p>
        <ul class="well choices">{#each CHOICES as [name, text] (name)}<li><strong>{name}</strong><span class="dim">{text}</span></li>{/each}</ul>
        <p>Before anything is saved, you see what will happen. Nothing changes until you confirm.</p>
      {:else}
        <p>Not sure what a word means? Press the small <span class="demo"><Icon name="info" /></span> next to it.</p>
        <p>Press <strong>Help</strong> <span class="demo"><Icon name="help" /></span> for the full list of words and this tour.</p>
        <p>Other sections: <strong>Specs</strong> are the rules, <strong>Tasks</strong> are all the work, <strong>Records</strong> are the proof, and <strong>Overview</strong> has the totals. A small number in the menu counts what is there, for example 8 items waiting in Review.</p>
        <p>If the connection drops, a message at the top says what you can still do.</p>
      {/if}
    </div>
  {/key}
  {#snippet footer()}
    {#if !last}<button class="flat skip" onclick={finish}>Skip the tour</button>{/if}
    {#if step}<button onclick={() => go(step - 1)}>Back</button>{/if}
    <button class="primary" onclick={() => (last ? finish() : go(step + 1))}>{last ? 'Start reviewing' : 'Next'}</button>
  {/snippet}
</Dialog>

<style>
  .step { gap: var(--sp4); }
  .sample { gap: var(--sp1); }
  .choices { display: grid; gap: var(--sp3); }
  .choices li { display: grid; }
  .demo { display: inline-grid; vertical-align: -.15em; color: var(--gold); }
  .skip { margin-right: auto; color: var(--dim); }
</style>
