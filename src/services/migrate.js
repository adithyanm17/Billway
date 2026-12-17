'use strict';
// The app was first called "EDAC Billing". Carry its database over to the new data folder once.
const fs = require('node:fs');
const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');

function migrateData(oldDir, newDir) {
  const from = path.join(oldDir, 'billing.db');
  const to = path.join(newDir, 'billing.db');
  if (fs.existsSync(to) || !fs.existsSync(from)) return false;
  fs.mkdirSync(newDir, { recursive: true });
  const db = new DatabaseSync(from);
  try {
    db.prepare('VACUUM INTO ?').run(to); // includes changes still in the write-ahead log
  } finally {
    db.close();
  }
  return true;
}

module.exports = { migrateData };
