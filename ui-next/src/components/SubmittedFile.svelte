<script lang="ts">
  import { changedCopies } from '../lib/changed.ts';
  import { dateTime, fileName, fileSize, mediaName, plural } from '../lib/copy.ts';
  import { fileDiffers } from '../lib/domain.ts';
  import { previewOf } from '../lib/preview.ts';
  import type { Shown } from '../lib/preview.ts';
  import { useQuery } from '../lib/query.svelte.ts';
  import { wholeFileQuery } from '../lib/resources.ts';
  import type { SubmittedFile } from '../lib/types.ts';
  import CodeView from './CodeView.svelte';
  import Facts from './Facts.svelte';
  import Icon from './Icon.svelte';
  import Marked from './Marked.svelte';
  import QueryView from './QueryView.svelte';
  import Skeleton from './Skeleton.svelte';

  /** The one exact file that a decision is about: who says what about it, which version it is, and
   *  what is in it. The text is shown as text. It is never rendered or run. */
  let { slug, file, uri, hash, use, changed, onreload, shown = $bindable('start') }: {
    slug: string;
    file: SubmittedFile;
    uri: string;
    /** The fingerprint that the review or the receipt names. */
    hash: string;
    use: 'review' | 'task' | 'receipt';
    /** Set when results of an older version stopped counting. */
    changed?: { since: string; results: number; show: () => void } | undefined;
    /** Reads the file again, with what it belongs to. */
    onreload: () => void;
    /** How much of the text somebody asked for. */
    shown?: Shown;
  } = $props();
  const web = $derived(/^https?:\/\//.test(uri));
  const kind = $derived(mediaName(file.media_type));
  const differs = $derived(fileDiffers(file, hash));
  /** The stored copy is another one by now, and nobody compared that one yet. */
  const moved = $derived(!differs && changedCopies.has(slug, file));
  const whole = useQuery(() => (shown === 'all' && previewOf(file, 'part').cut ? wholeFileQuery(slug, file) : null));
  const seen = $derived(previewOf(file, shown, whole.current?.data));
  const cut = $derived(file.text !== null && seen.cut);
  const language = $derived(file.media_type === 'application/json' ? 'json' : /typescript|javascript|rust|python|sql/.test(file.media_type) ? 'code' : file.media_type === 'text/markdown' ? 'text' : 'plain');
  /** Every coloured word is an element of its own. A phone would need seconds to draw those of a very
   *  long file, so it has no colours. */
  const painted = $derived(seen.here > 1000 ? 'plain' : language);
  const whyNot = $derived.by((): string => {
    // The server cannot tell a text that is too large from one that was never sent.
    if (kind === 'File' || /^(text\/|application\/json)/.test(file.media_type)) return 'No copy of this file was handed in';
    return `This file is ${/^[AEIOU]/.test(kind) ? 'an' : 'a'} ${kind} and cannot be previewed here`;
  });
  const VERSION = {
    review: 'Approving this review approves exactly this version. If the file changes, earlier approvals stop counting.',
    task: 'An approval counts for exactly this version. If the file changes, earlier approvals stop counting.',
    receipt: 'This receipt counts for exactly this version of the file.',
  };
</script>

<div class="file">
  {#if file.summary}<div class="said"><strong>What the agent says it did</strong><p><bdi><Marked text={file.summary} /></bdi></p></div>{/if}
  {#if changed}
    <p class="changed"><span><strong class="gold">Changed since the check of {dateTime(changed.since)}.</strong> {plural(changed.results, 'earlier result')} stopped counting.</span> <button type="button" class="flat link" onclick={changed.show}>See earlier results</button></p>
  {/if}
  <Facts rows={[
    { name: 'File name', text: fileName(uri), marked: true },
    ...(file.size_bytes === null ? [] : [{ name: 'Size', text: `${fileSize(file.size_bytes)}${file.lines === null ? '' : `, ${file.lines.toLocaleString()} ${file.lines === 1 ? 'line' : 'lines'}`}` }]),
    { name: 'Kind', text: kind },
    ...(file.submitted_at === null ? [] : [{ name: changed ? 'Last changed' : 'Handed in', text: dateTime(file.submitted_at) }]),
    { name: 'Fingerprint of the file', hash, term: 'fingerprint', note: VERSION[use] },
    { name: 'Stored at', address: uri, copies: 'address of the file', open: web, note: web ? 'A web address. It opens in a new tab, and what you see there may be newer than this version.' : 'An address inside your project’s own file storage. It is not a web page, so a browser cannot open it.' },
  ]} />
  {#if file.text !== null}
    <div class={['proof', { differs }]}>
      <span class={differs ? 'bad' : moved ? 'gold' : 'ok'}><Icon name={differs || moved ? 'attention' : 'check'} /></span>
      {#if differs}
        <div><strong class="bad">Fingerprint does not match the file shown</strong>
          <p>The text below is not the file that was handed in. Somebody or something changed the stored copy. Do not approve it. Ask for changes, so the agent hands it in again.</p>
          <Facts rows={[{ name: 'Fingerprint of the text below', hash: file.content_hash ?? '' }]} />
        </div>
      {:else if moved}
        <div><strong class="gold">The file changed while it was loading.</strong><p>Load it again to see the newest version.</p><div><button type="button" onclick={onreload}>Load it again</button></div></div>
      {:else}<div><strong class="ok">Fingerprint matches the file shown</strong>{#if cut}<p>The whole file was compared, not only the part below.</p>{/if}</div>{/if}
    </div>
    {#if cut && shown === 'all' && !moved}
      <QueryView query={whole.current} what="the whole file">
        {#snippet skeleton()}<Skeleton shape="lines" count={2} />{/snippet}
        {#snippet children(_data)}{/snippet}
      </QueryView>
    {/if}
    <CodeView
      text={seen.text} language={painted} what={cut ? 'the part shown' : 'the file'}
      caption={differs ? 'The stored copy. It is not the file that was handed in' : moved ? 'The file as it was before it changed' : cut ? 'The first part of the file, exactly as it was submitted' : 'The file exactly as it was submitted'}
      note={cut ? `Showing the first ${seen.here.toLocaleString()} lines of ${seen.total.toLocaleString()}` : ''}
      bind:open={() => shown !== 'start', (open) => { shown = open ? 'part' : 'start'; }}
    />
    {#if cut && shown === 'part'}<div><button type="button" onclick={() => { shown = 'all'; }}>Show all {seen.total.toLocaleString()} lines</button></div>{/if}
  {:else}
    <div class="proof"><span class="dim"><Icon name="info" /></span>
      <div><strong>{whyNot}</strong>
        <p>Deliver has its fingerprint, but not its content, so it cannot compare the two. {use === 'review' ? 'Open the file where it is stored before you decide.' : ''}</p></div>
    </div>
  {/if}
</div>

<style>
  .file { display: grid; gap: var(--sp4); grid-template-columns: minmax(0, 1fr); }
  .said { padding-left: var(--sp3); border-left: 2px solid var(--rim); }
  .changed { display: flex; flex-wrap: wrap; align-items: center; gap: 0 var(--sp2); }
  .changed button { margin-left: calc(-1 * var(--sp1)); }
  .proof { display: grid; grid-template-columns: auto minmax(0, 1fr); gap: var(--sp2); align-items: start; }
  .proof > span { height: 1.5em; display: grid; place-items: center; }
  .differs { padding: var(--sp3); border: 1px solid var(--red); border-radius: 8px; }
  .proof > div { display: grid; gap: var(--sp1); }
</style>
