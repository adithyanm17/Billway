'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const { createUpdater } = require('../src/main/updater');

function setup({ answer = true, backupFails = false, available = true, offline = false } = {}) {
  const log = [];
  const updater = Object.assign(new EventEmitter(), {
    checkForUpdates: async () => {
      if (offline) throw new Error('no network');
      return { isUpdateAvailable: available, updateInfo: { version: '9.0.0' } };
    },
    quitAndInstall: () => log.push('install'),
  });
  const updates = createUpdater({
    updater,
    ask: async () => { log.push('ask'); return answer; },
    backup: () => { if (backupFails) throw new Error('disk full'); log.push('backup'); },
    fail: () => log.push('fail'),
  });
  const downloaded = async () => {
    updater.emit('update-downloaded', { version: '9.0.0' });
    await new Promise((r) => setImmediate(r));
  };
  return { log, updater, updates, downloaded };
}

test('the database is copied before an update is installed', async () => {
  const t = setup();
  assert.equal(t.updater.autoInstallOnAppQuit, false);
  assert.deepEqual(await t.updates.check(), { status: 'downloading', version: '9.0.0' });
  await t.downloaded();
  assert.deepEqual(t.log, ['ask', 'backup', 'install']);
});

test('no install when the person says later, or when the copy fails', async () => {
  const later = setup({ answer: false });
  await later.downloaded();
  assert.deepEqual(later.log, ['ask']);
  assert.equal((await later.updates.check()).status, 'ready'); // asks again from Settings
  const broken = setup({ backupFails: true });
  await broken.downloaded();
  assert.deepEqual(broken.log, ['ask', 'fail']);
});

test('update check: up to date, offline, or not an installed copy', async () => {
  assert.equal((await setup({ available: false }).updates.check()).status, 'current');
  assert.equal((await setup({ offline: true }).updates.check()).status, 'offline');
  assert.equal((await createUpdater({}).check()).status, 'unsupported');
  const unpublished = setup();
  unpublished.updater.checkForUpdates = async () => { throw Object.assign(new Error('x'), { code: 'ERR_UPDATER_LATEST_VERSION_NOT_FOUND' }); };
  assert.equal((await unpublished.updates.check()).status, 'none');
});
