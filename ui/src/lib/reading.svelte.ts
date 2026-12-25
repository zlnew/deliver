import { marksIn } from './marks.ts';
import { cutPages, linesOf } from './pages.ts';
import type { Query } from './query.svelte.ts';
import type { SubmittedFile, WholeFile } from './types.ts';

/** A longer text starts with this many lines. */
const FOLD = 12;

/** The text of the work, and how much of it somebody has on the screen. The page that asks for a yes
 *  reads this too, so it can say what is not on the screen. */
export class Reading {
  open = $state(false);
  page = $state(0);
  readonly #file: () => SubmittedFile | null;
  readonly #whole: () => Query<WholeFile> | null;
  constructor(file: () => SubmittedFile | null, whole: () => Query<WholeFile> | null) {
    this.#file = file;
    this.#whole = whole;
  }
  readonly #all = $derived.by(() => this.#whole()?.data ?? null);
  /** The copy that the server has is not the work that was handed in. */
  readonly differs = $derived.by(() => {
    const file = this.#file();
    return !!file && [file.content_hash, this.#all?.content_hash].some((hash) => hash != null && hash !== file.artifact_hash);
  });
  readonly #text = $derived.by(() => this.#all?.text ?? this.#file()?.text ?? '');
  readonly lines = $derived.by(() => linesOf(this.#text));
  readonly marks = $derived.by(() => marksIn(this.lines));
  readonly total = $derived.by(() => Math.max(this.lines.length, this.#file()?.lines ?? 0));
  /** The server sent only the start of it so far. */
  readonly cut = $derived.by(() => this.lines.length < this.total);
  readonly foldable = $derived.by(() => this.total > FOLD + 2);
  readonly pages = $derived.by(() => cutPages(this.foldable && !this.open ? this.lines.slice(0, FOLD) : this.lines));
  readonly at = $derived.by(() => Math.min(this.page, this.pages.length - 1));
  readonly on = $derived.by(() => this.pages[this.at]!);
  readonly complete = $derived.by(() => !this.cut && !this.on.part && this.on.from === 0 && this.on.to === this.total);
}
