'use strict';
const { app, BrowserWindow, ipcMain, dialog, Menu, shell, nativeImage } = require('electron');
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
const location = require('../services/location');

// EDAC_DATA_DIR keeps tests away from real data.
if (process.env.EDAC_DATA_DIR) app.setPath('userData', process.env.EDAC_DATA_DIR);
app.setAppUserModelId('com.edac.billing');

let api;
let dataDir; // the folder chosen for the database, files and pictures
const dbFile = () => path.join(dataDir, location.DB_NAME);
let picked = null; // the folder last chosen in the folder picker
let win;
let updates = createUpdater({}); // replaced by startUpdates in the installed app

const fail = (message) => { throw new UserError(message); };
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
  const { html, name, landscape } = api.call('print.build', args);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'edac-print-'));
  const file = path.join(dir, 'document.html');
  fs.writeFileSync(file, html);
  const view = new BrowserWindow({ show: false, webPreferences: { javascript: false, sandbox: true } });
  try {
    await view.loadFile(file);
    return await job(view.webContents, name, landscape);
  } finally {
    view.destroy();
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

const renderPdf = (args) => withPrintWindow(args, (contents) => contents.printToPDF({
  pageSize: 'A4', printBackground: true, preferCSSPageSize: true,
}));

const native = {
  'native.print': (args) => withPrintWindow(args, (contents, name, landscape) => new Promise((resolve, reject) => {
    contents.print({ printBackground: true, silent: false, landscape: !!landscape }, (ok, reason) => {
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

  'native.backup': async ({ theme } = {}) => {
    const out = await dialog.showSaveDialog(win, {
      defaultPath: `billway-backup-${today()}.zip`, filters: [{ name: 'BillWay backup', extensions: ['zip'] }],
    });
    if (out.canceled) return null;
    fs.writeFileSync(out.filePath, (theme && api.call('settings.saveTheme', { theme }), exportBackup(api.db, app.getPath('userData'))));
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

  'native.erase': (args) => {
    if (args?.confirm !== 'ERASE') throw new UserError('Type ERASE to confirm');
    const copy = path.join(dataDir, 'billing-before-erase.db');
    fs.rmSync(copy, { force: true });
    api.db.prepare('VACUUM INTO ?').run(copy);
    api.call('data.erase', args);
    return copy;
  },

  'native.dataPath': () => dbFile(),
  'native.dataLocation': () => ({ folder: dataDir, asked: location.readLocation(app.getPath('userData')).chosen }),

  'native.pickDataFolder': async () => {
    const out = await dialog.showOpenDialog(win, { title: 'Folder for BillWay data', defaultPath: dataDir, properties: ['openDirectory', 'createDirectory'] });
    if (out.canceled) return null;
    [picked] = out.filePaths;
    return { folder: picked, hasData: picked !== dataDir && location.hasData(picked), same: picked === dataDir };
  },

  // keep: stay where it is. Otherwise move to (or open) the folder that was just picked.
  'native.useDataFolder': ({ keep, useExisting } = {}) => {
    const appDir = app.getPath('userData');
    const folder = keep ? dataDir : picked || fail('Choose a folder first');
    if (folder === dataDir) { location.writeLocation(appDir, dataDir); return { folder }; }
    const moving = !location.hasData(folder);
    const file = location.prepareFolder(api.db, folder, useExisting);
    const next = createApi(file); // opened before the old one is let go
    const previous = dataDir;
    try {
      location.writeLocation(appDir, folder);
    } catch (e) {
      next.close();
      throw e;
    }
    api.close();
    api = next;
    dataDir = folder;
    picked = null;
    return { folder, kept: moving ? location.setAside(previous) : path.join(previous, location.DB_NAME) };
  },
  'native.version': () => app.getVersion(),
  'native.checkUpdate': () => updates.check(),
};

// Closing the window asks first, so a half-typed document is not lost by a stray click.
let quitting = false;
function confirmClose() {
  win.on('close', (e) => {
    if (quitting) return;
    const answer = dialog.showMessageBoxSync(win, {
      type: 'question', title: 'Close BillWay', message: 'Do you want to close BillWay?',
      detail: 'Anything not saved will be lost.', buttons: ['Close', 'Cancel'], defaultId: 1, cancelId: 1,
    });
    if (answer !== 0) e.preventDefault();
  });
}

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
      const copy = path.join(dataDir, 'billing-before-update.db');
      fs.rmSync(copy, { force: true });
      api.db.prepare('VACUUM INTO ?').run(copy);
      quitting = true;
    },
    fail: (message) => dialog.showErrorBox('Update not installed', message),
  });
  updates.check();
}

// The window and taskbar carry the company logo once one is uploaded.
function showCompanyIcon() {
  const { logo } = api.call('auth.brand');
  win.setIcon(logo ? nativeImage.createFromDataURL(logo) : path.join(__dirname, '..', 'renderer', 'logo.png'));
}

function createWindow(show = true) {
  win = new BrowserWindow({
    title: 'BillWay', icon: path.join(__dirname, '..', 'renderer', 'logo.png'),
    width: 1360, height: 860, minWidth: 1000, minHeight: 640, show,
    webPreferences: { preload: path.join(__dirname, 'preload.js'), contextIsolation: true, sandbox: true },
  });
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  win.webContents.on('will-navigate', (e) => e.preventDefault());
  showCompanyIcon();
  return win.loadFile(path.join(__dirname, '..', 'renderer', 'index.html')).then(() => win);
}

// A drive that is unplugged or a folder that was renamed must not lead to a fresh, empty database.
function findData(appDir) {
  for (;;) {
    const { folder, chosen } = location.readLocation(appDir);
    if (!chosen || folder === appDir || location.hasData(folder)) return folder;
    const answer = dialog.showMessageBoxSync({
      type: 'warning', title: 'BillWay data not found', message: `The data folder is not available:\n${folder}`,
      detail: 'Connect the drive or put the folder back and try again, or point BillWay to where the data is now.',
      buttons: ['Try again', 'Find the data', 'Close'], defaultId: 0, cancelId: 2,
    });
    if (answer === 2) { app.exit(0); return folder; }
    if (answer === 1) {
      const found = dialog.showOpenDialogSync({ title: 'Folder holding billing.db', properties: ['openDirectory'] });
      if (found && location.hasData(found[0])) location.writeLocation(appDir, found[0]);
    }
  }
}

function init() {
  if (!process.env.EDAC_DATA_DIR) migrateData(path.join(app.getPath('appData'), 'EDAC Billing'), app.getPath('userData'));
  dataDir = findData(app.getPath('userData'));
  api = createApi(dbFile());
  ipcMain.handle('api', async (event, name, args) => {
    try {
      if (name.startsWith('native.') && name !== 'native.resetWithWindows' && !api.auth.isUnlocked()) {
        throw new UserError('The app is locked');
      }
      const data = name.startsWith('native.') && native[name] ? await native[name](args) : api.call(name, args);
      if (['settings.saveImage', 'native.restore', 'native.erase', 'native.useDataFolder'].includes(name)) showCompanyIcon();
      return { ok: true, data };
    } catch (e) {
      if (!(e instanceof UserError)) console.error(name, e);
      return { ok: false, error: e.message };
    }
  });
}

module.exports = { init, createWindow, renderPdf, getApi: () => api, openPdfWindow, cleanUpViews, confirmClose };

// The end-to-end test requires this file and drives it itself.
if (!process.env.EDAC_E2E) {
  if (!app.requestSingleInstanceLock()) {
    app.quit();
  } else {
    app.on('second-instance', () => { if (win) { if (win.isMinimized()) win.restore(); win.focus(); } });
    app.whenReady().then(() => {
      Menu.setApplicationMenu(null);
      init();
      return createWindow().then(() => { confirmClose(); startUpdates(); });
    }).catch((e) => { dialog.showErrorBox('BillWay could not start', e.message); app.quit(); });
    app.on('window-all-closed', () => app.quit());
    app.on('quit', () => { cleanUpViews(); if (api) api.close(); });
  }
}
