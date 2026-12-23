'use strict';
// Permanent deletion: one record, or all the data. Cancelling keeps a record; this removes it.
const { tx } = require('./db');
const { fail } = require('./util');
const { getDoc, assertEditable, snapshot, assertStock } = require('./documents');
const { removeVoucher } = require('./ledger');

// Children first, so that clearing them in this order never leaves a dangling reference.
const RECORDS = ['voucher_entries', 'vouchers', 'payments', 'advance_uses', 'advances', 'stock_moves', 'scrap', 'challan_returns',
  'attachments', 'part_images', 'doc_lines', 'documents', 'number_counters'];

function deleteDocument(db, doc) {
  // A document that something else still counts on has to be freed first.
  if (doc.status === 'active') assertEditable(db, doc);
  const id = doc.id;
  const parts = db.prepare('SELECT DISTINCT part_id FROM stock_moves WHERE doc_id=?').all(id).map((r) => r.part_id);
  const before = snapshot(db, parts);
  db.prepare('DELETE FROM stock_moves WHERE doc_id=?').run(id);
  assertStock(db, before);
  // Only proformas and cancelled documents can still point here.
  db.prepare('UPDATE doc_lines SET source_line_id=NULL WHERE source_line_id IN (SELECT id FROM doc_lines WHERE doc_id=?)').run(id);
  db.prepare('UPDATE documents SET source_id=NULL WHERE source_id=?').run(id);
  db.prepare('UPDATE advances SET ref_doc_id=NULL WHERE ref_doc_id=?').run(id);
  db.prepare('SELECT id FROM payments WHERE doc_id=?').all(id).forEach((p) => removeVoucher(db, 'PAY', p.id));
  ['payments', 'advance_uses', 'challan_returns'].forEach((t) => db.prepare(`DELETE FROM ${t} WHERE doc_id=?`).run(id));
  removeVoucher(db, 'DOC', id);
  db.prepare('DELETE FROM documents WHERE id=?').run(id);
}

module.exports = (db) => ({
  'documents.delete': ({ id }) => tx(db, () => {
    const doc = getDoc(db, id);
    // A revised quotation goes with all its earlier revisions.
    const all = db.prepare('SELECT * FROM documents WHERE doc_type=? AND doc_no=? ORDER BY revision DESC').all(doc.doc_type, doc.doc_no);
    all.forEach((d) => deleteDocument(db, d));
    return true;
  }),

  'payments.delete': ({ id }) => tx(db, () => {
    db.prepare('SELECT id FROM payments WHERE id=?').get(id) || fail('Payment not found');
    removeVoucher(db, 'PAY', id);
    db.prepare('DELETE FROM payments WHERE id=?').run(id);
    return true;
  }),

  'advances.delete': ({ id }) => tx(db, () => {
    const adv = db.prepare('SELECT * FROM advances WHERE id=?').get(id) || fail('Advance not found');
    if (db.prepare("SELECT 1 FROM advance_uses WHERE advance_id=? AND status='active' LIMIT 1").get(id)) {
      fail(`${adv.adv_no} is adjusted or refunded. Undo that first.`);
    }
    db.prepare('SELECT id FROM advance_uses WHERE advance_id=?').all(id).forEach((u) => removeVoucher(db, 'ADVR', u.id));
    db.prepare('DELETE FROM advance_uses WHERE advance_id=?').run(id);
    removeVoucher(db, 'ADV', id);
    db.prepare('DELETE FROM advances WHERE id=?').run(id);
    return true;
  }),

  // Empties the software. Company settings and the password stay unless everything is asked for.
  'data.erase': ({ confirm, everything }) => {
    if (confirm !== 'ERASE') fail('Type ERASE to confirm');
    tx(db, () => {
      db.exec('PRAGMA defer_foreign_keys = ON');
      RECORDS.forEach((t) => db.exec(`DELETE FROM ${t}`));
      // Ledgers of parties and hand-made ones go; the built-in ones stay, at zero.
      db.exec('DELETE FROM ledgers WHERE system_key IS NULL');
      db.exec("UPDATE ledgers SET opening_balance=0");
      ['customers', 'suppliers', 'parts'].forEach((t) => db.exec(`DELETE FROM ${t}`));
      if (everything) db.exec('DELETE FROM settings');
      else db.exec("INSERT OR REPLACE INTO settings (key,value) VALUES ('setup_done','true')");
    });
    return true;
  },
});
