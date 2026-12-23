'use strict';
const { tx } = require('./db');
const { nextNumber } = require('./settings');
const { fail, money, text, num, date } = require('./util');

const system = (db, key) => db.prepare('SELECT id FROM ledgers WHERE system_key=?').get(key).id;

// Bills raised on a name that was not added to the masters still need an account of their own.
function unsavedLedger(db, name, isCustomer) {
  const full = `${name} (unsaved ${isCustomer ? 'customer' : 'supplier'})`;
  const found = db.prepare('SELECT id FROM ledgers WHERE name=?').get(full);
  if (found) return found.id;
  return Number(db.prepare('INSERT INTO ledgers (name,group_id,opening_type) VALUES (?,(SELECT id FROM ledger_groups WHERE name=?),?)')
    .run(full, isCustomer ? 'Sundry Debtors' : 'Sundry Creditors', isCustomer ? 'Dr' : 'Cr').lastInsertRowid);
}
const billsCustomer = (doc) => ['INVOICE', 'CN', 'DN'].includes(doc.doc_type);

function partyLedger(db, doc) {
  const { customer_id, supplier_id } = doc;
  if (!customer_id && !supplier_id) return unsavedLedger(db, doc.party_name, billsCustomer(doc));
  const isCustomer = !!customer_id;
  const col = isCustomer ? 'customer_id' : 'supplier_id';
  const partyId = isCustomer ? customer_id : supplier_id;
  const found = db.prepare(`SELECT id FROM ledgers WHERE ${col}=?`).get(partyId);
  if (found) return found.id;
  const party = db.prepare(`SELECT name FROM ${isCustomer ? 'customers' : 'suppliers'} WHERE id=?`).get(partyId);
  const taken = db.prepare('SELECT 1 FROM ledgers WHERE name=?').get(party.name);
  const name = taken ? `${party.name} (${isCustomer ? 'Customer' : 'Supplier'})` : party.name;
  return Number(db.prepare(`INSERT INTO ledgers (name,group_id,${col},opening_type)
    VALUES (?,(SELECT id FROM ledger_groups WHERE name=?),?,?)`)
    .run(name, isCustomer ? 'Sundry Debtors' : 'Sundry Creditors', partyId, isCustomer ? 'Dr' : 'Cr')
    .lastInsertRowid);
}

// Each separate tax (cess and the like) has its own ledger, one for sales and one for purchases.
function taxLedger(db, name, side) {
  const full = `${name} (${side === 'out' ? 'Output' : 'Input'} tax)`;
  const found = db.prepare('SELECT id FROM ledgers WHERE name=?').get(full);
  if (found) return found.id;
  return Number(db.prepare('INSERT INTO ledgers (name,group_id) VALUES (?,(SELECT id FROM ledger_groups WHERE name=?))')
    .run(full, side === 'out' ? 'Duties and Taxes' : 'Tax Receivable').lastInsertRowid);
}

function removeVoucher(db, sourceType, sourceId) {
  db.prepare('DELETE FROM vouchers WHERE source_type=? AND source_id=?').run(sourceType, sourceId);
}

// entries: [ledgerId, signedAmount] where positive = debit and negative = credit.
function writeVoucher(db, head, entries) {
  const lines = entries.map(([id, a]) => [id, money(a)]).filter(([, a]) => a !== 0);
  if (!lines.length) return null;
  const diff = money(lines.reduce((s, [, a]) => s + a, 0));
  if (diff !== 0) fail(`Voucher does not balance (difference ${diff})`);
  const id = Number(db.prepare(`INSERT INTO vouchers
    (voucher_no,voucher_type,voucher_date,ref_no,narration,source_type,source_id) VALUES (?,?,?,?,?,?,?)`)
    .run(head.voucher_no, head.voucher_type, head.voucher_date, head.ref_no || null, head.narration || null,
      head.source_type, head.source_id ?? null).lastInsertRowid);
  const insert = db.prepare('INSERT INTO voucher_entries (voucher_id,ledger_id,dr,cr) VALUES (?,?,?,?)');
  lines.forEach(([ledgerId, a]) => insert.run(id, ledgerId, a > 0 ? a : 0, a < 0 ? -a : 0));
  return id;
}

// Accounting entry for a saved document. Quotes, orders and POs post nothing.
function postDocument(db, doc) {
  removeVoucher(db, 'DOC', doc.id);
  const map = {
    INVOICE: { type: 'Sales', party: 1, goods: 'sales', tax: 'out' },
    DN: { type: 'Debit Note', party: 1, goods: 'sales', tax: 'out' },
    CN: { type: 'Credit Note', party: -1, goods: 'sales_return', tax: 'out' },
    GR: { type: 'Purchase', party: -1, goods: 'purchase', tax: 'in' },
    SDN: { type: 'Debit Note', party: 1, goods: 'purchase_return', tax: 'in' },
  }[doc.doc_type];
  if (!map || doc.status !== 'active') return;

  const sign = -map.party; // the goods and tax side mirrors the party side
  const entries = [[partyLedger(db, doc), map.party * doc.total], [system(db, map.goods), sign * doc.subtotal]];
  if (doc.inter_state) {
    entries.push([system(db, `${map.tax}_igst`), sign * doc.tax_total]);
  } else {
    const cgst = money(doc.tax_total / 2);
    entries.push([system(db, `${map.tax}_cgst`), sign * cgst]);
    entries.push([system(db, `${map.tax}_sgst`), sign * money(doc.tax_total - cgst)]);
  }
  entries.push([system(db, 'round_off'), sign * doc.round_off]);
  entries.push([system(db, map.tax === 'out' ? 'charges_in' : 'charges_out'), sign * doc.charges_total]);
  if (doc.pre_tax_total) entries.push([taxLedger(db, doc.pre_tax_name, map.tax), sign * doc.pre_tax_total]);
  db.prepare(`SELECT tax2_name AS name, SUM(tax2_amount) AS v FROM doc_lines WHERE doc_id=? AND tax2_amount<>0 GROUP BY tax2_name`)
    .all(doc.id).forEach((t) => entries.push([taxLedger(db, t.name, map.tax), sign * t.v]));
  writeVoucher(db, {
    voucher_no: doc.doc_no, voucher_type: map.type, voucher_date: doc.doc_date,
    ref_no: doc.doc_no, narration: doc.party_name, source_type: 'DOC', source_id: doc.id,
  }, entries);
}

// doc is the invoice or goods receipt the payment settles.
function postPayment(db, pay, doc) {
  removeVoucher(db, 'PAY', pay.id);
  if (pay.status !== 'active') return;
  const isCustomer = billsCustomer(doc);
  const sign = pay.direction === 'IN' ? 1 : -1;
  const gross = money(pay.amount + pay.tds + pay.other_deduction);
  // For a supplier payment the deductions are credited, so they follow the money's side.
  writeVoucher(db, {
    voucher_no: pay.pay_no, voucher_type: pay.direction === 'IN' ? 'Receipt' : 'Payment',
    voucher_date: pay.pay_date, ref_no: doc.doc_no, narration: pay.remarks || doc.party_name,
    source_type: 'PAY', source_id: pay.id,
  }, [
    [system(db, pay.mode === 'Cash' ? 'cash' : 'bank'), sign * pay.amount],
    [system(db, isCustomer ? 'tds_receivable' : 'tds_payable'), sign * pay.tds],
    [system(db, isCustomer ? 'discount_allowed' : 'discount_received'), sign * pay.other_deduction],
    [partyLedger(db, doc), -sign * gross],
  ]);
}

function advanceVoucher(db, sourceType, sourceId, active, head, direction, mode, amount, tds, party) {
  removeVoucher(db, sourceType, sourceId);
  if (!active) return;
  const sign = direction === 'IN' ? 1 : -1;
  writeVoucher(db, { ...head, source_type: sourceType, source_id: sourceId }, [
    [system(db, mode === 'Cash' ? 'cash' : 'bank'), sign * amount],
    [system(db, direction === 'IN' ? 'tds_receivable' : 'tds_payable'), sign * tds],
    [partyLedger(db, party), -sign * money(amount + tds)],
  ]);
}

// An advance sits in the party's ledger as money on account until it is adjusted or refunded.
function postAdvance(db, adv) {
  advanceVoucher(db, 'ADV', adv.id, adv.status === 'active', {
    voucher_no: adv.adv_no, voucher_type: adv.direction === 'IN' ? 'Receipt' : 'Payment', voucher_date: adv.adv_date,
    ref_no: adv.adv_no, narration: `Advance - ${adv.party_name}`,
  }, adv.direction, adv.mode, adv.amount, adv.tds, adv);
}

// Returning unused advance: the same entry the other way round.
function postAdvanceRefund(db, adv, use) {
  advanceVoucher(db, 'ADVR', use.id, use.status === 'active', {
    voucher_no: `${adv.adv_no}-R${use.id}`, voucher_type: adv.direction === 'IN' ? 'Payment' : 'Receipt', voucher_date: use.use_date,
    ref_no: adv.adv_no, narration: `Advance refund - ${adv.party_name}`,
  }, adv.direction === 'IN' ? 'OUT' : 'IN', use.mode, use.amount, 0, adv);
}

const signedOpening = (l) => (l.opening_type === 'Dr' ? l.opening_balance : -l.opening_balance);

function services(db) {
  const balances = () => db.prepare(`SELECT l.*, g.name AS group_name, g.nature,
      COALESCE(SUM(e.dr),0) AS dr, COALESCE(SUM(e.cr),0) AS cr
    FROM ledgers l JOIN ledger_groups g ON g.id=l.group_id
    LEFT JOIN voucher_entries e ON e.ledger_id=l.id GROUP BY l.id ORDER BY l.name`).all()
    .map((l) => ({ ...l, balance: money(signedOpening(l) + l.dr - l.cr) }));

  return {
    'ledger.groups': () => db.prepare('SELECT * FROM ledger_groups ORDER BY name').all(),
    'ledger.list': balances,

    'ledger.save': (data) => {
      const name = text(data.name) || fail('Ledger name is required');
      const group = num(data.group_id, 'Group', { min: 1 });
      const opening = num(data.opening_balance, 'Opening balance');
      const type = data.opening_type === 'Cr' ? 'Cr' : 'Dr';
      const dupe = db.prepare('SELECT id FROM ledgers WHERE name=?').get(name);
      if (dupe && dupe.id !== data.id) fail(`Ledger "${name}" already exists`);
      if (data.id) {
        const old = db.prepare('SELECT * FROM ledgers WHERE id=?').get(data.id);
        const fixed = old.system_key || old.customer_id || old.supplier_id;
        db.prepare('UPDATE ledgers SET name=?, group_id=?, opening_balance=?, opening_type=? WHERE id=?')
          .run(fixed ? old.name : name, fixed ? old.group_id : group, opening, type, data.id);
        return data.id;
      }
      return Number(db.prepare('INSERT INTO ledgers (name,group_id,opening_balance,opening_type) VALUES (?,?,?,?)')
        .run(name, group, opening, type).lastInsertRowid);
    },

    'ledger.statement': ({ id, from, to }) => {
      const ledger = db.prepare('SELECT * FROM ledgers WHERE id=?').get(id) || fail('Ledger not found');
      const start = from || '0000-00-00';
      const end = to || '9999-99-99';
      const prior = db.prepare(`SELECT COALESCE(SUM(e.dr-e.cr),0) AS v FROM voucher_entries e
        JOIN vouchers v ON v.id=e.voucher_id WHERE e.ledger_id=? AND v.voucher_date<?`).get(id, start).v;
      const opening = money(signedOpening(ledger) + prior);
      let running = opening;
      const rows = db.prepare(`SELECT v.voucher_date, v.voucher_no, v.voucher_type, v.ref_no, v.narration, e.dr, e.cr
        FROM voucher_entries e JOIN vouchers v ON v.id=e.voucher_id
        WHERE e.ledger_id=? AND v.voucher_date BETWEEN ? AND ? ORDER BY v.voucher_date, v.id`)
        .all(id, start, end)
        .map((r) => { running = money(running + r.dr - r.cr); return { ...r, balance: running }; });
      return { ledger, opening, rows, closing: running };
    },

    'ledger.vouchers': () => db.prepare(`SELECT v.*, SUM(e.dr) AS amount FROM vouchers v
      JOIN voucher_entries e ON e.voucher_id=v.id GROUP BY v.id ORDER BY v.voucher_date DESC, v.id DESC`).all(),

    'ledger.voucherLines': ({ id }) => db.prepare('SELECT ledger_id, dr, cr FROM voucher_entries WHERE voucher_id=? ORDER BY id').all(id),

    'ledger.journal': ({ id, voucher_date, narration, entries }) => tx(db, () => {
      date(voucher_date, 'Date');
      const rows = (entries || []).filter((e) => e.ledger_id && (Number(e.dr) || Number(e.cr)));
      if (rows.length < 2) fail('Enter at least two lines');
      const signed = rows.map((e) => [num(e.ledger_id, 'Ledger', { min: 1 }),
        num(e.dr, 'Debit') - num(e.cr, 'Credit')]);
      // An edited journal keeps its number.
      const old = id ? db.prepare("SELECT * FROM vouchers WHERE id=? AND source_type='MANUAL'").get(id) || fail('Only journal entries can be edited here') : null;
      if (old) db.prepare('DELETE FROM vouchers WHERE id=?').run(old.id);
      return writeVoucher(db, {
        voucher_no: old ? old.voucher_no : nextNumber(db, 'JOURNAL', voucher_date), voucher_type: 'Journal', voucher_date,
        narration: text(narration), source_type: 'MANUAL',
      }, signed);
    }),

    'ledger.deleteJournal': ({ id }) => {
      db.prepare("DELETE FROM vouchers WHERE id=? AND source_type='MANUAL'").run(id);
      return true;
    },

    'ledger.trialBalance': () => {
      const rows = balances().filter((l) => l.balance !== 0)
        .map((l) => ({ name: l.name, group_name: l.group_name, dr: Math.max(l.balance, 0), cr: Math.max(-l.balance, 0) }));
      const sum = (k) => money(rows.reduce((s, r) => s + r[k], 0));
      return { rows, dr: sum('dr'), cr: sum('cr') };
    },
  };
}

module.exports = services;
Object.assign(module.exports, { postDocument, postPayment, postAdvance, postAdvanceRefund, removeVoucher });
