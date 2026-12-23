'use strict';
// Backups are a zip holding the whole database (documents, settings, images) and a small manifest.
const fs = require('node:fs');
const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');
const { zip, unzip } = require('./zip');
const { fail, today } = require('./util');

const DB_NAME = 'billing.db';

function exportBackup(db, workDir) {
  const copy = path.join(workDir, `export-${process.pid}.db`);
  fs.rmSync(copy, { force: true });
  db.prepare('VACUUM INTO ?').run(copy);
  try {
    return zip([
      ['manifest.json', JSON.stringify({ app: 'BillWay', created: today() })],
      [DB_NAME, fs.readFileSync(copy)],
    ]);
  } finally {
    fs.rmSync(copy, { force: true });
  }
}

function assertBillingDatabase(file) {
  let db;
  try {
    db = new DatabaseSync(file, { readOnly: true });
    const tables = new Set(db.prepare("SELECT name FROM sqlite_master WHERE type='table'").all().map((t) => t.name));
    const ok = ['settings', 'documents', 'doc_lines', 'parts', 'ledgers'].every((t) => tables.has(t));
    if (!ok || db.prepare('PRAGMA quick_check').get().quick_check !== 'ok') throw new Error('not a BillWay database');
  } catch {
    fail('This file is not a BillWay backup, or it is damaged');
  } finally {
    if (db) db.close();
  }
}

// Write the database inside a backup (.zip, or a plain .db copy) to dest, after checking it.
function extractBackup(source, dest) {
  let data = fs.readFileSync(source);
  if (data.subarray(0, 2).toString() === 'PK') {
    try {
      data = unzip(data).get(DB_NAME);
    } catch {
      data = null;
    }
    if (!data) fail('This file is not a BillWay backup, or it is damaged');
  }
  fs.writeFileSync(dest, data);
  try {
    assertBillingDatabase(dest);
  } catch (e) {
    fs.rmSync(dest, { force: true });
    throw e;
  }
}

// Put a checked database in place of the live one. The live database must already be closed.
function replaceDatabase(incoming, live) {
  ['-wal', '-shm', ''].forEach((suffix) => fs.rmSync(live + suffix, { force: true }));
  fs.renameSync(incoming, live);
}

module.exports = { exportBackup, extractBackup, replaceDatabase, assertBillingDatabase };
