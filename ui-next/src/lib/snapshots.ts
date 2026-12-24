/** Offline copy of display summaries: key, title and state label, nothing else. Written only when
 *  the server asks for no token (UI spec §2). Evidence, comments and tokens never go in here. */
export interface Snapshot {
  slug: string;
  syncedAt: number;
  rows: { key: string; title: string; state: string }[];
}

const STORE = 'summaries';

function open(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open('deliver-summaries', 1);
    request.onupgradeneeded = () => request.result.createObjectStore(STORE, { keyPath: 'slug' });
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error ?? new Error('IndexedDB is not available'));
  });
}
async function run<T>(mode: IDBTransactionMode, work: (store: IDBObjectStore) => IDBRequest<T>): Promise<T | null> {
  try {
    const db = await open();
    return await new Promise<T>((resolve, reject) => {
      const request = work(db.transaction(STORE, mode).objectStore(STORE));
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error ?? new Error('IndexedDB request failed'));
    }).finally(() => db.close());
  } catch {
    // Private browsing or blocked storage. The offline copy is a convenience, so go on without it.
    return null;
  }
}

export const snapshots = {
  save: (snapshot: Snapshot) => run('readwrite', (s) => s.put(snapshot)),
  read: (slug: string) => run<Snapshot | undefined>('readonly', (s) => s.get(slug)),
  /** The one that was saved last, for a start that names no project. That is not always the project that
   *  somebody opened last: a tab in the background saves its list too. */
  latest: async (): Promise<Snapshot | undefined> =>
    (await run<Snapshot[]>('readonly', (s) => s.getAll()))?.reduce<Snapshot | undefined>((last, s) => (last && last.syncedAt >= s.syncedAt ? last : s), undefined),
  clear: () => run('readwrite', (s) => s.clear()),
};
