'use strict';
const { app, BrowserWindow, ipcMain, dialog, Menu, shell } = require('electron');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createApi } = require('../services/api');
const { UserError, today } = require('../services/util');
const { windowsVerify } = require('./windows-verify');
const { createUpdater } = require('./updater');
const { workbook } = require('../services/xlsx');
const { migrateData } = require('../services/migrate');
const { exportBackup, extractBackup, replaceDatabase } = require('../services/backup');

// EDAC_DATA_DIR keeps tests away from real data.
if (process.env.EDAC_DATA_DIR) app.setPath('userData', process.env.EDAC_DATA_DIR);
app.setAppUserModelId('com.edac.billing');

let api;
const dbFile = () => path.join(app.getPath('userData'), 'billing.db');
let win;
let updates = createUpdater({}); // replaced by startUpdates in the installed app

const safeName = (name) => name.replace(/[^\w.-]+/g, '-');

// Copies of attachments made for viewing; removed when the app closes.
let viewDir;
function tempCopy(file) {
  viewDir ||= fs.mkdtempSync(path.join(os.tmpdir(), 'billway-view-'));
  const target = path.join(fs.mkdtempSync(path.join(viewDir, 'f-')), file.name);
  fs.writeFileSync(target, file.data);
  return target;
}
function cleanUpViews() {
  try {
    if (viewDir) fs.rmSync(viewDir, { recursive: true, force: true });
  } catch { /* a file still open in another program stays behind in the temp folder */ }
}

async function openPdfWindow(file, title) {
  const view = new BrowserWindow({
    title, width: 900, height: 900, parent: win, autoHideMenuBar: true,
    webPreferences: { plugins: true, sandbox: true },
  });
  view.on('page-title-updated', (e) => e.preventDefault());
  view.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  await view.loadFile(file);
  return view;
}

// Load printable HTML in a hidden window, run a job on it, then clean up.
async function withPrintWindow(args, job) {
  const { html, name } = api.call('print.build', args);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'edac-print-'));
  const file = path.join(dir, 'document.html');
  fs.writeFileSync(file, html);
  const view = new BrowserWindow({ show: false, webPreferences: { javascript: false, sandbox: true } });
  try {
    await view.loadFile(file);
    return await job(view.webContents, name);
  } finally {
    view.destroy();
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

const renderPdf = (args) => withPrintWindow(args, (contents) => contents.printToPDF({
  pageSize: 'A4', printBackground: true, preferCSSPageSize: true,
}));

const native = {
  'native.print': (args) => withPrintWindow(args, (contents) => new Promise((resolve, reject) => {
    contents.print({ printBackground: true, silent: false }, (ok, reason) => {
      if (ok || /cancel/i.test(reason)) resolve(ok);
      else reject(new UserError(`Printing failed: ${reason}`));
    });
  })),

  'native.pdf': async (args) => {
    const { name } = api.call('print.build', args);
    const out = await dialog.showSaveDialog(win, {
      defaultPath: `${safeName(name)}.pdf`, filters: [{ name: 'PDF', extensions: ['pdf'] }],
    });
    if (out.canceled) return null;
    fs.writeFileSync(out.filePath, await renderPdf(args));
    return out.filePath;
  },

  'native.excel': async ({ name, sheets }) => {
    const out = await dialog.showSaveDialog(win, {
      defaultPath: `${safeName(name)}.xlsx`, filters: [{ name: 'Excel workbook', extensions: ['xlsx'] }],
    });
    if (out.canceled) return null;
    try {
      fs.writeFileSync(out.filePath, workbook(sheets));
    } catch (e) {
      if (e.code === 'EBUSY' || e.code === 'EPERM') throw new UserError('Close the file in Excel and try again');
      throw e;
    }
    return out.filePath;
  },

  'native.attachmentSave': async ({ id }) => {
    const file = api.call('attachments.file', { id });
    const out = await dialog.showSaveDialog(win, { defaultPath: file.name });
    if (out.canceled) return null;
    fs.writeFileSync(out.filePath, file.data);
    return out.filePath;
  },

  // PDFs open in a viewer window of the app (with its own print and download); old Word and Excel files in their program.
  'native.attachmentOpen': async ({ id }) => {
    const file = api.call('attachments.file', { id });
    const target = tempCopy(file);
    if (file.view === 'pdf') await openPdfWindow(target, file.name);
    else {
      const problem = await shell.openPath(target);
      if (problem) throw new UserError(`Could not open ${file.name}: ${problem}`);
    }
    return true;
  },

  'native.backup': async () => {
    const out = await dialog.showSaveDialog(win, {
      defaultPath: `billway-backup-${today()}.zip`, filters: [{ name: 'BillWay backup', extensions: ['zip'] }],
    });
    if (out.canceled) return null;
    fs.writeFileSync(out.filePath, exportBackup(api.db, app.getPath('userData')));
    return out.filePath;
  },

  'native.restore': async () => {
    const picked = await dialog.showOpenDialog(win, {
      properties: ['openFile'], filters: [{ name: 'BillWay backup', extensions: ['zip', 'db'] }],
    });
    if (picked.canceled) return null;
    const live = dbFile();
    const incoming = `${live}.incoming`;
    const previous = path.join(path.dirname(live), 'billing-before-restore.db');
    extractBackup(picked.filePaths[0], incoming); // checked before anything is touched
    fs.rmSync(previous, { force: true });
    api.db.prepare('VACUUM INTO ?').run(previous);
    api.close();
    try {
      replaceDatabase(incoming, live);
      api = createApi(live);
    } catch (e) {
      fs.copyFileSync(previous, live);
      api = createApi(live);
      throw e;
    }
    api.db.prepare("INSERT OR REPLACE INTO settings (key,value) VALUES ('setup_done','true')").run();
    return picked.filePaths[0];
  },

  // Forgotten password: Windows confirms who is at the computer, then a new password is set.
  'native.resetWithWindows': async ({ password, confirm }) => {
    const status = api.call('auth.status');
    if (!status.enabled || !status.windows_unlock) throw new UserError('Unlocking with Windows is not turned on');
    if (password !== confirm) throw new UserError('The two passwords do not match');
    if (String(password || '').length < 4) throw new UserError('Password must have at least 4 characters');
    const result = await windowsVerify();
    if (result === 'Canceled') throw new UserError('Windows verification was cancelled');
    if (result === 'Unavailable') throw new UserError('Windows sign-in (Windows Hello) is not set up on this computer. Use the hint question.');
    if (result !== 'Verified') throw new UserError('Windows could not verify you');
    api.auth.resetPassword(password);
    return api.call('auth.status');
  },

  'native.dataPath': () => dbFile(),
  'native.version': () => app.getVersion(),
  'native.checkUpdate': () => updates.check(),
};

// Only the installed app can replace itself; a copy run from the source folder is left alone.
function startUpdates() {
  if (!app.isPackaged) return;
  updates = createUpdater({
    updater: require('electron-updater').autoUpdater,
    ask: async (version) => (await dialog.showMessageBox(win, {
      type: 'info', title: 'Update ready', message: `BillWay ${version} is ready to install.`,
      detail: 'Save your work first. BillWay copies the database, closes, installs and opens again.',
      buttons: ['Restart and install', 'Later'], defaultId: 1, cancelId: 1,
    })).response === 0,
    backup: () => {
      const copy = path.join(app.getPath('userData'), 'billing-before-update.db');
      fs.rmSync(copy, { force: true });
      api.db.prepare('VACUUM INTO ?').run(copy);
    },
    fail: (message) => dialog.showErrorBox('Update not installed', message),
  });
  updates.check();
}

function createWindow(show = true) {
  win = new BrowserWindow({
    title: 'BillWay', icon: path.join(__dirname, '..', 'renderer', 'logo.png'),
    width: 1360, height: 860, minWidth: 1000, minHeight: 640, show,
    webPreferences: { preload: path.join(__dirname, 'preload.js'), contextIsolation: true, sandbox: true },
  });
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  win.webContents.on('will-navigate', (e) => e.preventDefault());
  return win.loadFile(path.join(__dirname, '..', 'renderer', 'index.html')).then(() => win);
}

function init() {
  if (!process.env.EDAC_DATA_DIR) migrateData(path.join(app.getPath('appData'), 'EDAC Billing'), app.getPath('userData'));
  api = createApi(dbFile());
  ipcMain.handle('api', async (event, name, args) => {
    try {
      if (name.startsWith('native.') && name !== 'native.resetWithWindows' && !api.auth.isUnlocked()) {
        throw new UserError('The app is locked');
      }
      const data = name.startsWith('native.') && native[name] ? await native[name](args) : api.call(name, args);
      return { ok: true, data };
    } catch (e) {
      if (!(e instanceof UserError)) console.error(name, e);
      return { ok: false, error: e.message };
    }
  });
}

module.exports = { init, createWindow, renderPdf, getApi: () => api, openPdfWindow, cleanUpViews };

// The end-to-end test requires this file and drives it itself.
if (!process.env.EDAC_E2E) {
  if (!app.requestSingleInstanceLock()) {
    app.quit();
  } else {
    app.on('second-instance', () => { if (win) { if (win.isMinimized()) win.restore(); win.focus(); } });
    app.whenReady().then(() => {
      Menu.setApplicationMenu(null);
      init();
      return createWindow().then(startUpdates);
    }).catch((e) => { dialog.showErrorBox('BillWay could not start', e.message); app.quit(); });
    app.on('window-all-closed', () => app.quit());
    app.on('quit', () => { cleanUpViews(); if (api) api.close(); });
  }
}
