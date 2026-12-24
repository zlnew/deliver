<script lang="ts">
  import { useQuery } from '../lib/query.svelte.ts';
  import { messageQuery } from '../lib/resources.ts';
  import CodeView from './CodeView.svelte';
  import Disclosure from './Disclosure.svelte';
  import QueryView from './QueryView.svelte';
  import Skeleton from './Skeleton.svelte';

  /** The content of one message to another system, put together when somebody asks for it. It is
   *  shown whole or not at all, and never from memory. */
  let { slug, eventId, caption }: { slug: string; eventId: string; caption: string } = $props();
  let open = $state(false);
  const message = useQuery(() => (open ? messageQuery(slug, eventId) : null));
</script>

<Disclosure title={open ? 'Hide exact message' : 'Show exact message'} bind:open>
  {#if open}
    <QueryView query={message.current} what="the message" exact>
      {#snippet skeleton()}<Skeleton shape="lines" count={6} />{/snippet}
      {#snippet children(found)}
        {#if found.message}<CodeView text={JSON.stringify(found.message, null, 2)} {caption} what="the exact message" language="json" />
        {:else if found.missing === 'entry'}<p>This entry cannot be found in the history, so the message cannot be shown. Tell the person who gave you access.</p>
        {:else}<p>The receipt of this message cannot be found, so the message cannot be shown. Tell the person who gave you access.</p>{/if}
      {/snippet}
    </QueryView>
  {/if}
</Disclosure>
