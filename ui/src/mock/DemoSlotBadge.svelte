<span class="demo">Demo</span>

<style>
  .demo { white-space: nowrap; padding: 2px var(--sp2); border: 1px dashed var(--rim); border-radius: 5px; font-size: var(--s12); color: var(--gold); }
  @container app (max-width: 18rem) { .demo { display: none; } }
  /* With more room the top bar has its own badge. */
  @container app (min-width: 30rem) { .demo { display: none; } }
</style>
