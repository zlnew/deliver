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
