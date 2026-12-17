'use strict';
const { tx } = require('./db');
const { nextNumber } = require('./settings');
const { balanceOf, getDoc } = require('./documents');
const { postPayment } = require('./ledger');
const { fail, money, num, date, text } = require('./util');

const MODES = ['Bank Transfer', 'UPI', 'Cheque', 'Cash', 'Card'];

module.exports = (db) => ({
  'payments.list': () => db.prepare(`SELECT p.*, d.doc_no, d.doc_type, d.party_name FROM payments p
    JOIN documents d ON d.id=p.doc_id ORDER BY p.pay_date DESC, p.id DESC`).all(),

  // Invoices and goods receipts that still have money to move either way. Settled ones are left out.
  'payments.open': () => {
    // Unused advances per party, so a bill can offer to use one.
    const unused = db.prepare(`SELECT COALESCE(SUM(a.amount + a.tds - COALESCE((SELECT SUM(u.amount) FROM advance_uses u
        WHERE u.advance_id=a.id AND u.status='active'),0)),0) AS v FROM advances a
      WHERE a.status='active' AND (a.customer_id=? OR a.supplier_id=?)`);
    return db.prepare("SELECT * FROM documents WHERE doc_type IN ('INVOICE','GR') AND status='active' ORDER BY COALESCE(NULLIF(due_date,''),doc_date), id")
      .all().map((d) => {
        const { credit, debit, paid, advance, balance } = balanceOf(db, d);
        return {
          id: d.id, doc_type: d.doc_type, doc_no: d.doc_no, party_name: d.party_name, doc_date: d.doc_date,
          customer_id: d.customer_id, supplier_id: d.supplier_id, due_date: d.due_date || d.doc_date, ref_no: d.ref_no,
          total: d.total, credit, debit, paid, advance, balance,
          available: money(unused.get(d.customer_id, d.supplier_id).v),
        };
      }).filter((d) => d.balance !== 0);
  },

  'payments.save': (data) => tx(db, () => {
    const doc = getDoc(db, data.doc_id);
    if (!['INVOICE', 'GR'].includes(doc.doc_type) || doc.status !== 'active') fail('Choose an active invoice or goods receipt');
    const direction = data.direction === 'OUT' ? 'OUT' : 'IN';
    const payDate = date(data.pay_date, 'Payment date');
    if (payDate < doc.doc_date) fail(`Payment date cannot be before ${doc.doc_no} (${doc.doc_date})`);
    const amount = money(num(data.amount, 'Amount'));
    const tds = money(num(data.tds, 'TDS'));
    const other = money(num(data.other_deduction, 'Other deduction'));
    const gross = money(amount + tds + other);
    if (gross <= 0) fail('Enter the amount');
    const mode = MODES.includes(data.mode) ? data.mode : fail('Choose a mode of payment');

    const { balance } = balanceOf(db, doc);
    const settling = direction === (doc.doc_type === 'INVOICE' ? 'IN' : 'OUT');
    if (settling) {
      if (gross > balance) fail(`Only ${Math.max(balance, 0).toFixed(2)} is due on ${doc.doc_no}`);
    } else {
      if (tds || other) fail('A refund cannot carry deductions');
      if (gross > -balance) fail(`Only ${Math.max(-balance, 0).toFixed(2)} is refundable on ${doc.doc_no}`);
    }

    const payNo = nextNumber(db, `PAY_${direction}`, payDate);
    const id = Number(db.prepare(`INSERT INTO payments
      (pay_no,direction,doc_id,pay_date,amount,tds,other_deduction,mode,txn_ref,remarks) VALUES (?,?,?,?,?,?,?,?,?,?)`)
      .run(payNo, direction, doc.id, payDate, amount, tds, other, mode, text(data.txn_ref), text(data.remarks)).lastInsertRowid);
    postPayment(db, db.prepare('SELECT * FROM payments WHERE id=?').get(id), doc);
    return { id, pay_no: payNo };
  }),

  'payments.cancel': ({ id }) => tx(db, () => {
    const pay = db.prepare('SELECT * FROM payments WHERE id=?').get(id) || fail('Payment not found');
    db.prepare("UPDATE payments SET status='cancelled' WHERE id=?").run(id);
    postPayment(db, { ...pay, status: 'cancelled' }, getDoc(db, pay.doc_id));
    return true;
  }),
});
module.exports.MODES = MODES;
