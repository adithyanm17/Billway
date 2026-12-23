'use strict';
// Money received from customers or paid to suppliers before there is a bill for it.
//
// Accounting: an advance posts straight to the party's own ledger (Dr cash/bank, Cr customer, or
// Dr supplier, Cr cash/bank). Adjusting it against an invoice or goods receipt later moves no money
// and posts nothing: both sides are already in that ledger. A refund of the unused part posts back.
const { tx } = require('./db');
const { nextNumber } = require('./settings');
const { balanceOf, getDoc } = require('./documents');
const { postAdvance, postAdvanceRefund } = require('./ledger');
const { MODES } = require('./payments');
const { fail, money, num, date, text } = require('./util');

const usedSum = (db, id, kind) => money(db.prepare(`SELECT COALESCE(SUM(amount),0) AS v FROM advance_uses
  WHERE advance_id=? AND status='active' AND kind=?`).get(id, kind).v);

function withFigures(db, a) {
  const adjusted = usedSum(db, a.id, 'adjust');
  const refunded = usedSum(db, a.id, 'refund');
  const gross = money(a.amount + a.tds);
  return { ...a, gross, adjusted, refunded, unused: a.status === 'active' ? money(gross - adjusted - refunded) : 0 };
}

const partyColumn = (direction) => (direction === 'IN' ? 'customer_id' : 'supplier_id');

module.exports = (db) => {
  const row = (id) => db.prepare('SELECT * FROM advances WHERE id=?').get(id) || fail('Advance not found');
  const uses = (advanceId) => db.prepare(`SELECT u.*, d.doc_no FROM advance_uses u LEFT JOIN documents d ON d.id=u.doc_id
    WHERE u.advance_id=? AND u.status='active' ORDER BY u.use_date, u.id`).all(advanceId);
  const list = () => db.prepare(`SELECT a.*, d.doc_no AS order_no FROM advances a LEFT JOIN documents d ON d.id=a.ref_doc_id
    ORDER BY a.adv_date DESC, a.id DESC`).all().map((a) => withFigures(db, a));
  const paymentMode = (mode) => (MODES.includes(mode) ? mode : fail('Choose a mode of payment'));
  const open = (a) => (a.status === 'active' ? a : fail(`${a.adv_no} is cancelled`));

  return {
    'advances.list': list,
    'advances.uses': ({ id }) => uses(id),

    // Advances still unused for the party of an invoice or goods receipt.
    'advances.available': ({ doc_id }) => {
      const doc = getDoc(db, doc_id);
      if (!['INVOICE', 'GR'].includes(doc.doc_type)) return [];
      const direction = doc.doc_type === 'INVOICE' ? 'IN' : 'OUT';
      return list().filter((a) => a.direction === direction && a[partyColumn(direction)] === doc[partyColumn(direction)] && a.unused > 0);
    },

    'advances.save': (data) => tx(db, () => {
      const old = data.id ? open(row(data.id)) : null;
      const direction = old ? old.direction : data.direction === 'OUT' ? 'OUT' : 'IN';
      const table = direction === 'IN' ? 'customers' : 'suppliers';
      const party = db.prepare(`SELECT * FROM ${table} WHERE id=?`).get(data.party_id || 0)
        || fail(`Choose a ${direction === 'IN' ? 'customer' : 'supplier'}`);
      const advDate = date(data.adv_date, 'Date');
      const amount = money(num(data.amount, 'Amount'));
      const tds = money(num(data.tds, 'TDS'));
      if (amount <= 0) fail('Enter the amount');
      const mode = paymentMode(data.mode);
      let order = null;
      if (data.ref_doc_id) {
        order = getDoc(db, data.ref_doc_id);
        if (order.doc_type !== (direction === 'IN' ? 'ORDER' : 'PO') || order.status !== 'active') fail('Choose an active order');
        if (order[partyColumn(direction)] !== party.id) fail(`${order.doc_no} belongs to another party`);
      }
      if (old) {
        const used = uses(old.id);
        const taken = money(used.reduce((s, u) => s + u.amount, 0));
        if (used.length && old[partyColumn(direction)] !== party.id) fail(`${old.adv_no} is already adjusted or refunded, so the party cannot be changed`);
        if (money(amount + tds) < taken) fail(`${taken.toFixed(2)} of ${old.adv_no} is already adjusted or refunded`);
        if (used.some((u) => u.use_date < advDate)) fail(`Date cannot be after ${used[0].use_date}, when it was first used`);
      }
      const advNo = old ? old.adv_no : nextNumber(db, `ADV_${direction}`, advDate);
      const fields = [direction === 'IN' ? party.id : null, direction === 'OUT' ? party.id : null, party.name, order ? order.id : null,
        advDate, amount, tds, mode, text(data.txn_ref), text(data.remarks)];
      let id = old?.id;
      if (old) {
        db.prepare('UPDATE advances SET customer_id=?, supplier_id=?, party_name=?, ref_doc_id=?, adv_date=?, amount=?, tds=?, mode=?, txn_ref=?, remarks=? WHERE id=?')
          .run(...fields, id);
      } else {
        id = Number(db.prepare(`INSERT INTO advances
          (customer_id,supplier_id,party_name,ref_doc_id,adv_date,amount,tds,mode,txn_ref,remarks,adv_no,direction)
          VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`).run(...fields, advNo, direction).lastInsertRowid);
      }
      postAdvance(db, row(id));
      return { id, adv_no: advNo };
    }),

    'advances.adjust': ({ id, doc_id, amount, use_date }) => tx(db, () => {
      const adv = withFigures(db, open(row(id)));
      const doc = getDoc(db, doc_id);
      const wanted = adv.direction === 'IN' ? 'INVOICE' : 'GR';
      if (doc.doc_type !== wanted || doc.status !== 'active') fail(`Choose an active ${wanted === 'INVOICE' ? 'invoice' : 'goods receipt'}`);
      if (doc[partyColumn(adv.direction)] !== adv[partyColumn(adv.direction)]) fail(`${doc.doc_no} belongs to another party`);
      const on = date(use_date, 'Date');
      if (on < adv.adv_date || on < doc.doc_date) fail(`Date cannot be before the advance or ${doc.doc_no}`);
      const value = money(num(amount, 'Amount'));
      if (value <= 0) fail('Enter the amount');
      if (value > adv.unused) fail(`Only ${adv.unused.toFixed(2)} of ${adv.adv_no} is unused`);
      const due = balanceOf(db, doc).balance;
      if (value > due) fail(`Only ${Math.max(due, 0).toFixed(2)} is due on ${doc.doc_no}`);
      db.prepare("INSERT INTO advance_uses (advance_id,kind,doc_id,use_date,amount) VALUES (?,'adjust',?,?,?)").run(adv.id, doc.id, on, value);
      return true;
    }),

    'advances.refund': ({ id, amount, use_date, mode, txn_ref }) => tx(db, () => {
      const adv = withFigures(db, open(row(id)));
      const on = date(use_date, 'Date');
      if (on < adv.adv_date) fail('Refund date cannot be before the advance');
      const value = money(num(amount, 'Amount'));
      if (value <= 0) fail('Enter the amount');
      if (value > adv.unused) fail(`Only ${adv.unused.toFixed(2)} of ${adv.adv_no} is unused`);
      const useId = Number(db.prepare(`INSERT INTO advance_uses (advance_id,kind,use_date,amount,mode,txn_ref)
        VALUES (?,'refund',?,?,?,?)`).run(adv.id, on, value, paymentMode(mode), text(txn_ref)).lastInsertRowid);
      postAdvanceRefund(db, adv, db.prepare('SELECT * FROM advance_uses WHERE id=?').get(useId));
      return true;
    }),

    // Take back an adjustment (the advance becomes available again) or cancel a refund.
    'advances.undo': ({ id }) => tx(db, () => {
      const use = db.prepare("SELECT * FROM advance_uses WHERE id=? AND status='active'").get(id) || fail('Already undone');
      db.prepare("UPDATE advance_uses SET status='cancelled' WHERE id=?").run(id);
      if (use.kind === 'refund') postAdvanceRefund(db, row(use.advance_id), { ...use, status: 'cancelled' });
      return true;
    }),

    'advances.cancel': ({ id }) => tx(db, () => {
      const adv = open(row(id));
      if (uses(id).length) fail(`${adv.adv_no} has been adjusted or refunded. Undo that first.`);
      db.prepare("UPDATE advances SET status='cancelled' WHERE id=?").run(id);
      postAdvance(db, row(id));
      return true;
    }),
  };
};
