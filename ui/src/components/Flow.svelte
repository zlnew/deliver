<script lang="ts">
  /** The whole product in five steps. Step 4 is the reader's. */
  const STEPS: { name: string; text: string; you?: boolean }[] = [
    { name: 'Spec', text: 'The rules are written down and approved.' },
    { name: 'Task', text: 'An AI agent does one piece of the work.' },
    { name: 'Checks', text: 'Deliver tests the result against the rules.' },
    { name: 'Your decision', text: 'If something is not clear or needs a person, it stops and asks you.', you: true },
    { name: 'Receipt', text: 'Finished work leaves a proof of who approved what.' },
  ];
</script>

<ol>
  {#each STEPS as s, i (s.name)}
    <li class={{ you: s.you }}><span class="n" aria-hidden="true">{i + 1}</span><span><strong>{s.name}</strong><span class="dim">{s.text}</span></span></li>
  {/each}
</ol>

<style>
  ol { list-style: none; margin: 0; padding: 0; display: grid; }
  li { position: relative; display: grid; grid-template-columns: 1.75rem minmax(0, 1fr); gap: var(--sp3); padding-bottom: var(--sp3); }
  li:last-child { padding-bottom: 0; }
  li > span:last-child { display: grid; }
  li::before { content: ""; position: absolute; left: .875rem; top: 1.75rem; bottom: 0; border-left: 1px solid var(--edge); }
  li:last-child::before { display: none; }
  .n { width: 1.75rem; height: 1.75rem; display: grid; place-items: center; border: 1px solid var(--edge); border-radius: 8px; font: var(--s12) var(--mono); color: var(--dim); }
  .you .n { background: var(--brass); border-color: transparent; color: var(--on-brass); font-weight: 700; }
  .you strong { color: var(--gold); }
</style>
