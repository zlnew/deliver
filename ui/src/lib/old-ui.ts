/** The old UI kept a list of reviews in this database. Nothing reads it any more, so it goes. Asked at
 *  each start, because a tab of the old UI that is still open can make it again. If the database is not
 *  there, is in use or cannot be deleted, the app goes on all the same: this is no news for anybody. */
export function forgetOldUi(): void {
  try {
    indexedDB.deleteDatabase('deliver-offline');
  } catch {
    // The browser does not let this page use databases.
  }
}
