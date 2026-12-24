import { SvelteMap } from 'svelte/reactivity';
import type { SubmittedFile } from './types.ts';

type Version = Pick<SubmittedFile, 'task_key' | 'artifact_hash' | 'content_hash'>;
const keyOf = (slug: string, f: Version): string => `${slug}/${f.task_key}/${f.artifact_hash}/${f.content_hash}`;

/**
 * Copies of files that turned out to be another one than the review compared. Known at once, and kept
 * while the review is read again, however long that takes and also when it fails. Only a comparison
 * that began later ends it: a late answer to an older request says nothing about the copy of now.
 */
class ChangedCopies {
  readonly #since = new SvelteMap<string, number>();
  #clock = 0;

  has(slug: string, file: Version | null | undefined): boolean {
    return file != null && this.#since.has(keyOf(slug, file));
  }
  add(slug: string, file: Version): void {
    this.#since.set(keyOf(slug, file), (this.#clock += 1));
  }
  /** Reads a file together with what it belongs to, which compares the stored copy anew. */
  async compare<T extends { file: SubmittedFile | null }>(slug: string, read: () => Promise<T>): Promise<T> {
    const began = (this.#clock += 1);
    const found = await read();
    if (found.file) {
      const key = keyOf(slug, found.file);
      if ((this.#since.get(key) ?? began) < began) this.#since.delete(key);
    }
    return found;
  }
}
export const changedCopies = new ChangedCopies();
