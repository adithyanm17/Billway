'use strict';
const { openDatabase } = require('./db');
const { UserError } = require('./util');

function createApi(file) {
  const db = openDatabase(file);
  const methods = {};
  const auth = require('./auth')(db);
  Object.assign(methods, auth.methods);
  // The company logo and name, also for the start and login screens (answered while locked).
  methods['auth.brand'] = () => {
    const settings = require('./settings')(db)['settings.get']();
    return { logo: settings.images.logo, name: settings.company.name || '', theme: settings.theme };
  };
  ['settings', 'masters', 'documents', 'stock', 'payments', 'advances', 'ledger', 'reports', 'print', 'dashboard', 'attachments', 'history', 'notify', 'remove']
    .forEach((name) => Object.assign(methods, require(`./${name}`)(db)));

  // The first-run steps are offered only for a database with no records yet.
  methods['setup.status'] = () => ({
    needed: !db.prepare("SELECT 1 FROM settings WHERE key='setup_done'").get()
      && !['customers', 'suppliers', 'parts', 'documents'].some((t) => db.prepare(`SELECT 1 FROM ${t} LIMIT 1`).get()),
  });
  methods['setup.finish'] = () => {
    db.prepare("INSERT OR REPLACE INTO settings (key,value) VALUES ('setup_done','true')").run();
    return true;
  };

  const call = (name, args) => {
    if (!Object.hasOwn(methods, name)) throw new Error(`Unknown method ${name}`);
    // While locked, only the unlock methods answer. Enforced here, not by hiding screens.
    if (!name.startsWith('auth.') && !auth.isUnlocked()) throw new UserError('The app is locked');
    return methods[name](args || {});
  };
  return { call, db, auth, close: () => db.close() };
}

module.exports = { createApi };
