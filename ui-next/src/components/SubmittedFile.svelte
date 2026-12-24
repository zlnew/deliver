<script lang="ts">
  import { dateTime, fileName, fileSize, mediaName, plural } from '../lib/copy.ts';
  import { fileDiffers } from '../lib/domain.ts';
  import type { SubmittedFile } from '../lib/types.ts';
  import CodeView from './CodeView.svelte';
  import Facts from './Facts.svelte';
  import Icon from './Icon.svelte';

  /** The one exact file that a decision is about: who says what about it, which version it is, and
   *  what is in it. The text is shown as text. It is never rendered or run. */
  let { file, uri, hash, use, changed }: {
    file: SubmittedFile;
    uri: string;
    /** The fingerprint that the review or the receipt names. */
    hash: string;
    use: 'review' | 'task' | 'receipt';
    /** Set when results of an older version stopped counting. */
    changed?: { since: string; results: number; show: () => void } | undefined;
  } = $props();
  const web = $derived(/^https?:\/\//.test(uri));
  const kind = $derived(mediaName(file.media_type));
  const differs = $derived(fileDiffers(file, hash));
  const part = $derived(file.text === null || file.lines === null ? 0 : file.text.replace(/\n$/, '').split('\n').length);
  const cut = $derived(file.lines !== null && part < file.lines);
  const language = $derived(file.media_type === 'application/json' ? 'json' : /typescript|javascript|rust|python|sql/.test(file.media_type) ? 'code' : file.media_type === 'text/markdown' ? 'text' : 'plain');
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
  {#if file.summary}<div class="said"><strong>What the agent says it did</strong><p>{file.summary}</p></div>{/if}
  {#if changed}
    <p class="changed"><span><strong class="gold">Changed since the check of {dateTime(changed.since)}.</strong> {plural(changed.results, 'earlier result')} stopped counting.</span> <button type="button" class="flat link" onclick={changed.show}>See earlier results</button></p>
  {/if}
  <Facts rows={[
    { name: 'File name', text: fileName(uri) },
    ...(file.size_bytes === null ? [] : [{ name: 'Size', text: `${fileSize(file.size_bytes)}${file.lines === null ? '' : `, ${file.lines.toLocaleString()} ${file.lines === 1 ? 'line' : 'lines'}`}` }]),
    { name: 'Kind', text: kind },
    ...(file.submitted_at === null ? [] : [{ name: changed ? 'Last changed' : 'Handed in', text: dateTime(file.submitted_at) }]),
    { name: 'Fingerprint of the file', hash, term: 'fingerprint', note: VERSION[use] },
    { name: 'Stored at', address: uri, copies: 'address of the file', open: web, note: web ? 'A web address. It opens in a new tab, and what you see there may be newer than this version.' : 'An address inside your project’s own file storage. It is not a web page, so a browser cannot open it.' },
  ]} />
  {#if file.text !== null}
    <div class={['proof', { differs }]}>
      <span class={differs ? 'bad' : 'ok'}><Icon name={differs ? 'attention' : 'check'} /></span>
      {#if differs}
        <div><strong class="bad">Fingerprint does not match the file shown</strong>
          <p>The text below is not the file that was handed in. Somebody or something changed the stored copy. Do not approve it. Ask for changes, so the agent hands it in again.</p>
          <Facts rows={[{ name: 'Fingerprint of the text below', hash: file.content_hash ?? '' }]} />
        </div>
      {:else}<div><strong class="ok">Fingerprint matches the file shown</strong>{#if cut}<p>The whole file was compared, not only the part below.</p>{/if}</div>{/if}
    </div>
    <CodeView
      text={file.text} {language} what={cut ? 'the part shown' : 'the file'}
      caption={differs ? 'The stored copy. It is not the file that was handed in' : cut ? 'The first part of the file, exactly as it was submitted' : 'The file exactly as it was submitted'}
      note={cut ? `Showing the first ${part.toLocaleString()} lines of ${file.lines?.toLocaleString()}` : ''}
    />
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
