'use strict';
// Updates come from the GitHub releases named under "build.publish" in package.json.
// Nothing is installed unless the person says so, and the database is copied first.

// updater: electron-updater's autoUpdater, or null when this copy cannot update itself.
// ask(version): resolves true to install now. backup(): copies the database. fail(message): shows a problem.
function createUpdater({ updater, ask, backup, fail }) {
  if (!updater) return { check: async () => ({ status: 'unsupported' }) };
  updater.autoDownload = true;
  // Installing on quit would skip the database copy.
  updater.autoInstallOnAppQuit = false;

  let ready = null; // version that has been downloaded
  let asking = false;
  const offer = async () => {
    if (asking) return;
    asking = true;
    try {
      if (!(await ask(ready))) return;
      try {
        backup();
      } catch (e) {
        fail(`The update was not installed because the database could not be backed up: ${e.message}`);
        return;
      }
      updater.quitAndInstall(true, true); // without the setup wizard, then start again
    } finally {
      asking = false;
    }
  };
  updater.on('update-downloaded', (info) => { ready = info.version; offer(); });
  updater.on('error', (e) => console.error('update', e.message));

  return {
    async check() {
      if (ready) {
        offer();
        return { status: 'ready', version: ready };
      }
      try {
        const result = await updater.checkForUpdates();
        if (!result?.isUpdateAvailable) return { status: 'current' };
        // The download carries on by itself; "update-downloaded" asks when it is done.
        result.downloadPromise?.catch(() => {});
        return { status: 'downloading', version: result.updateInfo.version };
      } catch (e) {
        console.error('update', e.message);
        // GitHub answered, but there is no release to read: nothing published yet, or it is still a draft.
        const unpublished = /NO_PUBLISHED_VERSIONS|LATEST_VERSION_NOT_FOUND|CHANNEL_FILE_NOT_FOUND/.test(e.code || '')
          || e.statusCode === 404 || e.statusCode === 406;
        return { status: unpublished ? 'none' : 'offline' };
      }
    },
  };
}

module.exports = { createUpdater };
