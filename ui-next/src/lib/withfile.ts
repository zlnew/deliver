import { ApiError, textBudget } from './api.ts';
import type { FileOptions } from './api.ts';
import type { SubmittedFile, TaskBundle } from './types.ts';

/** The submitted file beside what it belongs to. */
export interface WithFile {
  file: SubmittedFile | null;
  /** The file changed faster than it could be read. Then there is no file here, and nothing may be
   *  decided until both are loaded again. */
  moved: boolean;
}
type GetFile = (key: string, o: FileOptions) => Promise<SubmittedFile | null>;

/** Reads a task and its file so that both are about the same version. The two are separate requests,
 *  so the file can change in between: then both are read once more, and after that it is given up.
 *  The file may use up that one refresh by itself, so both share one budget. */
export async function withFile<T>(getFile: GetFile, signal: AbortSignal, read: () => Promise<T>, taskOf: (found: T) => TaskBundle, known: string): Promise<T & WithFile> {
  const budget = textBudget();
  const same = (item: T, file: SubmittedFile | null): boolean => (file?.artifact_hash ?? null) === taskOf(item).artifact_hash;
  for (let last = false; ; last = true) {
    const found = read();
    try {
      // From a link the task is not known yet. Then the file waits for the item itself.
      const [item, file] = await Promise.all([found, getFile(known || taskOf(await found).task_key, { signal, budget })]);
      if (same(item, file)) return { ...item, file, moved: false };
      if (last) return { ...item, file: null, moved: true };
      if (budget.left) continue;
      // The file was refreshed already. The item only has to catch up with it.
      const newest = await read();
      return same(newest, file) ? { ...newest, file, moved: false } : { ...newest, file: null, moved: true };
    } catch (e) {
      if (!(e instanceof ApiError) || e.code !== 'ARTIFACT_HASH_MISMATCH') throw e;
      return { ...(await read()), file: null, moved: true };
    }
  }
}
