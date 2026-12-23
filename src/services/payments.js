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
          total: d.total, taxable: d.subtotal, tax: money(d.pre_tax_total + d.tax_total + d.other_tax_total), charges: d.charges_total, credit, debit, paid, advance, balance,
          available: money(unused.get(d.customer_id, d.supplier_id).v),
        };
      }).filter((d) => d.balance !== 0);
  },

  // For the payment form: the bill split by tax rate, its extra charges, and what was paid on it so far.
  'payments.bill': ({ id }) => {
    const doc = db.prepare("SELECT * FROM documents WHERE id=? AND doc_type IN ('INVOICE','GR')").get(id) || fail('Bill not found');
    const slabs = db.prepare(`SELECT tax_percent AS rate, COALESCE(tax2_name,'') AS other_name, tax2_percent AS other_rate,
        SUM(taxable) AS taxable, SUM(tax_amount) AS tax, SUM(tax2_amount) AS other_tax
      FROM doc_lines WHERE doc_id=? GROUP BY tax_percent, tax2_name, tax2_percent ORDER BY tax_percent`).all(id)
      .map((s) => ({ ...s, taxable: money(s.taxable), tax: money(s.tax), other_tax: money(s.other_tax) }));
    const paid = db.prepare("SELECT pay_no, pay_date, mode, amount, tds, other_deduction FROM payments WHERE doc_id=? AND status='active' ORDER BY pay_date, id").all(id);
    return { slabs, pre_tax_name: doc.pre_tax_name, pre_tax_percent: doc.pre_tax_percent, pre_tax_total: doc.pre_tax_total, charges: JSON.parse(doc.charges || '[]'), total: doc.total, history: paid, ...balanceOf(db, doc) };
  },

  'payments.save': (data) => tx(db, () => {
    // An edited payment is set aside first, so the bill's balance is worked out without it.
    const old = data.id ? db.prepare("SELECT * FROM payments WHERE id=? AND status='active'").get(data.id) || fail('A cancelled payment cannot be changed') : null;
    if (old) db.prepare("UPDATE payments SET status='cancelled' WHERE id=?").run(old.id);
    const doc = getDoc(db, old ? old.doc_id : data.doc_id);
    if (!['INVOICE', 'GR'].includes(doc.doc_type) || doc.status !== 'active') fail('Choose an active invoice or goods receipt');
    const direction = old ? old.direction : data.direction === 'OUT' ? 'OUT' : 'IN';
    const payDate = date(data.pay_date, 'Payment date');
    if (payDate < doc.doc_date) fail(`Payment date cannot be before ${doc.doc_no} (${doc.doc_date})`);
    const amount = money(num(data.amount, 'Amount'));
    // Taxes held back, each at its own percentage; together they are the TDS of this payment.
    const taxes = (data.deductions || []).filter((d) => Number(d.amount) || Number(d.rate)).map((d) => ({
      name: text(d.name) || fail('Name each tax that was deducted'), rate: num(d.rate, 'Tax %', { max: 100 }),
      base: money(num(d.base, 'Amount the tax is on')), amount: money(num(d.amount, 'Tax deducted')),
    }));
    const tds = taxes.length ? money(taxes.reduce((s, d) => s + d.amount, 0)) : money(num(data.tds, 'TDS'));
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

    const payNo = old ? old.pay_no : nextNumber(db, `PAY_${direction}`, payDate);
    const fields = [payDate, amount, tds, other, mode, text(data.txn_ref), text(data.remarks), taxes.length ? JSON.stringify(taxes) : null];
    let id = old?.id;
    if (old) {
      db.prepare("UPDATE payments SET pay_date=?, amount=?, tds=?, other_deduction=?, mode=?, txn_ref=?, remarks=?, deductions=?, status='active' WHERE id=?").run(...fields, id);
    } else {
      id = Number(db.prepare(`INSERT INTO payments
        (pay_date,amount,tds,other_deduction,mode,txn_ref,remarks,deductions,pay_no,direction,doc_id) VALUES (?,?,?,?,?,?,?,?,?,?,?)`)
        .run(...fields, payNo, direction, doc.id).lastInsertRowid);
    }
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
