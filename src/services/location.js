'use strict';
// Where the database, and with it every file and picture, is kept. A small pointer file in the
// app's own folder names the chosen folder; without one the data stays in the app's folder.
const fs = require('node:fs');
const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');
const { assertBillingDatabase } = require('./backup');
const { fail } = require('./util');

const DB_NAME = 'billing.db';
const pointer = (appDir) => path.join(appDir, 'data-location.json');

// chosen: null until the user has been asked.
function readLocation(appDir) {
  try {
    const { folder } = JSON.parse(fs.readFileSync(pointer(appDir), 'utf8'));
    return { folder: folder || appDir, chosen: true };
  } catch (e) {
    if (e.code === 'ENOENT') return { folder: appDir, chosen: false };
    throw e; // a damaged pointer must not quietly start an empty database
  }
}

function writeLocation(appDir, folder) {
  fs.mkdirSync(appDir, { recursive: true });
  fs.writeFileSync(pointer(appDir), JSON.stringify({ folder: folder === appDir ? null : folder }));
}

const hasData = (folder) => fs.existsSync(path.join(folder, DB_NAME));

// Makes the folder ready to hold the data: checks data already there, or writes a copy of db into it.
function prepareFolder(db, folder, useExisting) {
  const target = path.join(folder, DB_NAME);
  if (hasData(folder)) {
    if (!useExisting) fail('That folder already holds BillWay data');
    assertBillingDatabase(target);
    return target;
  }
  try {
    fs.mkdirSync(folder, { recursive: true });
    db.prepare('VACUUM INTO ?').run(target);
    const copy = new DatabaseSync(target, { readOnly: true });
    try {
      if (copy.prepare('PRAGMA quick_check').get().quick_check !== 'ok') throw new Error('copy failed its check');
    } finally {
      copy.close();
    }
  } catch (e) {
    fs.rmSync(target, { force: true });
    fail(`The data could not be copied to that folder (${e.message}). It stays where it was.`);
  }
  return target;
}

// After a move the old database is renamed, not deleted, so there is still a copy to go back to.
function setAside(folder) {
  const old = path.join(folder, DB_NAME);
  const aside = path.join(folder, 'billing-before-move.db');
  try {
    fs.rmSync(aside, { force: true });
    fs.renameSync(old, aside);
    return aside;
  } catch {
    return old;
  }
}

module.exports = { DB_NAME, readLocation, writeLocation, hasData, prepareFolder, setAside };
