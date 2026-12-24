<script lang="ts">
  import { arrive, leave } from '../lib/motion.ts';
  import { toasts } from '../lib/ui.svelte.ts';
  import Icon from './Icon.svelte';
</script>

<div class="toasts" role="status">
  {#each toasts.list as toast (toast.id)}
    <div class="toast" in:arrive={{ y: -10 }} out:leave>
      <span class={toast.tone}><Icon name={toast.tone === 'ok' ? 'check' : 'attention'} /></span><p>{toast.text}</p>
      <button class="flat" aria-label="Close this message" title="Close this message" onclick={() => toasts.dismiss(toast.id)}><Icon name="close" /></button>
    </div>
  {/each}
</div>

<style>
  .toasts {
    width: 100%; display: grid; grid-template-columns: minmax(0, 1fr); gap: var(--sp2); justify-items: center; pointer-events: none;
  }
  .toast {
    pointer-events: auto; display: flex; align-items: center; gap: var(--sp2); width: max-content; max-width: min(520px, 100%); padding: 2px 2px 2px var(--sp4);
    border: 1px solid var(--rim); border-radius: 12px; background: #1d1d1a; box-shadow: var(--sheen), 0 12px 36px #0008;
  }
  .toast p { padding-block: var(--sp2); }
</style>
