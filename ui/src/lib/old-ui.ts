/** Older versions kept lists with names of tasks in these databases. Nothing reads them any more, so they
 *  go. Asked at each start, because a tab of an old version that is still open can make them again. If a
 *  database is not there, is in use or cannot be deleted, the app goes on all the same: this is no news
 *  for anybody. */
export function forgetOldUi(): void {
  try {
    for (const name of ['deliver-offline', 'deliver-summaries']) indexedDB.deleteDatabase(name);
  } catch {
    // The browser does not let this page use databases.
  }
}

/** The key of this tab. Until 0.2.0-beta.3 it was kept under another name. A tab that is loaded again with
 *  this version goes on with it, and nothing stays under the old name. */
export function keyOfTab(name: string): string | null {
  const old = sessionStorage.getItem('deliver.token');
  if (old !== null) {
    if (sessionStorage.getItem(name) === null) sessionStorage.setItem(name, old);
    sessionStorage.removeItem('deliver.token');
  }
  return sessionStorage.getItem(name);
}
