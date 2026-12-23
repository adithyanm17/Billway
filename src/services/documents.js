'use strict';
const { tx } = require('./db');
const settings = require('./settings');
const { onHand, addMove, avgCost } = require('./stock');
const { postDocument, postPayment, removeVoucher } = require('./ledger');
const { fail, money, qty, text, num, date } = require('./util');

const TYPES = {
  // An enquiry is a request from a customer or prospect: no prices, no stock, no accounts.
  ENQ: { party: 'customer' },
  QUOTE: { party: 'customer', source: 'ENQ' },
  ORDER: { party: 'customer', source: 'QUOTE' },
  // An invoice can cover several orders or challans, linked line by line.
  INVOICE: { party: 'customer', source: ['ORDER', 'DC'], stock: -1, manySources: true },
  // A proforma is only an offer to bill: no stock, no accounts, and it never locks its source.
  PI: { party: 'customer', source: ['QUOTE', 'ORDER'] },
  // Delivery challans take goods out of stock. An invoice made from one does not take them again.
  DC: { party: 'customer', source: 'ORDER', stock: -1, capQty: true },
  SDC: { party: 'supplier', stock: -1, series: 'DC' },
  // Goods received from a customer: stock only, nothing to pay.
  CGR: { party: 'customer', stock: 1, series: 'GR' },
  PO: { party: 'supplier' },
  // A receipt can cover several POs (linked line by line) and may receive more than ordered.
  GR: { party: 'supplier', source: 'PO', stock: 1, manySources: true },
  CN: { party: 'customer', source: 'INVOICE', needsSource: true, stock: 1, optionalStock: true },
  DN: { party: 'customer', source: 'INVOICE', needsSource: true },
  SDN: { party: 'supplier', source: 'GR', needsSource: true, stock: -1, optionalStock: true },
};

const HEADER_TEXT = ['ref_no', 'ref_date', 'due_date', 'delivery_terms', 'payment_terms', 'dispatch_through', 'destination',
  'eway_bill_no', 'subject', 'terms', 'notes'];

const getDoc = (db, id) => db.prepare('SELECT * FROM documents WHERE id=?').get(id) || fail('Document not found');

// Later documents built on this one, through the header or through any of their lines.
const activeChildren = (db, id) => db.prepare(`SELECT doc_type, doc_no FROM documents WHERE status='active' AND doc_type<>'PI' AND (source_id=?
  OR id IN (SELECT l.doc_id FROM doc_lines l JOIN doc_lines s ON s.id=l.source_line_id WHERE s.doc_id=?))`).all(id, id);

// Numbers of the documents whose lines this one was made from.
const sourceNumbers = (db, id) => db.prepare(`SELECT DISTINCT d.doc_no FROM doc_lines l JOIN doc_lines s ON s.id=l.source_line_id
  JOIN documents d ON d.id=s.doc_id WHERE l.doc_id=? ORDER BY d.doc_no`).all(id).map((r) => r.doc_no);

const sourceLine = (db, lineId) => db.prepare(`SELECT s.*, d.doc_no, d.doc_type, d.doc_date, d.status, d.closed, d.supplier_id, d.customer_id, d.party_name, d.returnable
  FROM doc_lines s JOIN documents d ON d.id=s.doc_id WHERE s.id=?`).get(lineId);

// The same customer or supplier: by its record, or by name where the earlier document had none.
const sameParty = (earlier, header, key) => (earlier[key] ? earlier[key] === header[key]
  : String(earlier.party_name).toLowerCase() === header.party_name.toLowerCase());

function assertEditable(db, doc) {
  if (doc.status !== 'active') fail(`${doc.doc_no} is ${doc.status} and cannot be changed`);
  const child = activeChildren(db, doc.id)[0];
  if (child) fail(`${doc.doc_no} is already used in ${child.doc_no}. Cancel that first.`);
  if (db.prepare("SELECT 1 FROM challan_returns WHERE doc_id=? AND status='active' LIMIT 1").get(doc.id)) {
    fail(`${doc.doc_no} has goods returned against it. Undo those returns first.`);
  }
  const pay = db.prepare("SELECT pay_no FROM payments WHERE doc_id=? AND status='active' LIMIT 1").get(doc.id);
  if (pay) fail(`${doc.doc_no} has payment ${pay.pay_no}. Cancel the payment first.`);
  if (db.prepare("SELECT 1 FROM advance_uses WHERE doc_id=? AND status='active' LIMIT 1").get(doc.id)) {
    fail(`${doc.doc_no} has an advance adjusted against it. Undo the adjustment first.`);
  }
}

// What later records already count on, so that an edit cannot pull it away from under them.
function dependants(db, doc) {
  const dates = db.prepare(`SELECT doc_date AS d FROM documents WHERE status='active' AND doc_type<>'PI' AND (source_id=?
      OR id IN (SELECT l.doc_id FROM doc_lines l JOIN doc_lines s ON s.id=l.source_line_id WHERE s.doc_id=?))
    UNION ALL SELECT pay_date FROM payments WHERE doc_id=? AND status='active'
    UNION ALL SELECT use_date FROM advance_uses WHERE doc_id=? AND status='active'
    UNION ALL SELECT return_date FROM challan_returns WHERE doc_id=? AND status='active'`)
    .all(doc.id, doc.id, doc.id, doc.id, doc.id).map((r) => r.d).sort();
  const advance = db.prepare("SELECT 1 FROM advances WHERE ref_doc_id=? AND status='active' LIMIT 1").get(doc.id);
  return { first: dates[0], any: !!(dates.length || advance) };
}

// Each line that others are built on must stay, keep its item and not drop below what was used.
function assertLinesKept(db, doc, before, lines) {
  const linked = db.prepare(`SELECT d.doc_no FROM doc_lines l JOIN documents d ON d.id=l.doc_id
    WHERE l.source_line_id=? AND d.status='active' AND d.doc_type<>'PI' LIMIT 1`);
  before.forEach((was) => {
    const returned = returnedQty(db, was.id);
    const by = linked.get(was.id)?.doc_no || (returned ? 'a goods return' : null);
    if (!by) return;
    const name = was.part_no || was.description;
    const now = lines.find((l) => l.id === was.id) || fail(`${name} is used in ${by}, so it cannot be removed`);
    if (now.part_id !== was.part_id) fail(`${name} is used in ${by}, so its item cannot be changed`);
    const used = qty({
      ORDER: () => fulfilled(db, was.id), DC: () => Math.max(usedQty(db, was.id, 'INVOICE'), returned),
      INVOICE: () => usedQty(db, was.id, 'CN', true), GR: () => usedQty(db, was.id, 'SDN', true),
    }[doc.doc_type]?.() || 0);
    if (now.qty < used) fail(`${name}: ${used} is already used in ${by}, so the quantity cannot be less`);
  });
}

// Quantity of a source line already taken up by later documents of one type.
function usedQty(db, lineId, docType, stockOnly, exceptDoc = 0) {
  return qty(db.prepare(`SELECT COALESCE(SUM(l.qty),0) AS q FROM doc_lines l JOIN documents d ON d.id=l.doc_id
    WHERE l.source_line_id=? AND d.doc_type=? AND d.status='active' AND d.id<>? ${stockOnly ? 'AND d.affects_stock=1' : ''}`)
    .get(lineId, docType, exceptDoc).q);
}

// How much of an order line has gone out: invoiced directly, or delivered on a challan.
const fulfilled = (db, lineId, except = 0) => qty(usedQty(db, lineId, 'INVOICE', false, except) + usedQty(db, lineId, 'DC', false, except));

// How much of an order line has been billed, directly or through a challan made from the order.
const invoiced = (db, lineId) => qty(usedQty(db, lineId, 'INVOICE') + db.prepare(`SELECT l.id FROM doc_lines l JOIN documents d ON d.id=l.doc_id
  WHERE l.source_line_id=? AND d.doc_type='DC' AND d.status='active'`).all(lineId).reduce((sum, l) => sum + usedQty(db, l.id, 'INVOICE'), 0));

// Quantity of a returnable challan line that has come back.
const returnedQty = (db, lineId) => qty(db.prepare("SELECT COALESCE(SUM(qty),0) AS q FROM challan_returns WHERE line_id=? AND status='active'")
  .get(lineId).q);

const allowedSource = (spec, type) => [].concat(spec.source || []).includes(type);

// Invoice or goods receipt: what is still owed. Negative means money is due back.
function balanceOf(db, doc) {
  const noteType = doc.doc_type === 'INVOICE' ? ['CN', 'DN'] : ['SDN', null];
  const sum = (type) => (type ? money(db.prepare(`SELECT COALESCE(SUM(total),0) AS v FROM documents
    WHERE source_id=? AND doc_type=? AND status='active'`).get(doc.id, type).v) : 0);
  const credit = sum(noteType[0]);
  const debit = sum(noteType[1]);
  const settling = doc.doc_type === 'INVOICE' ? 'IN' : 'OUT';
  const paid = money(db.prepare(`SELECT COALESCE(SUM(CASE WHEN direction=? THEN 1 ELSE -1 END
    * (amount+tds+other_deduction)),0) AS v FROM payments WHERE doc_id=? AND status='active'`).get(settling, doc.id).v);
  const advance = money(db.prepare(`SELECT COALESCE(SUM(amount),0) AS v FROM advance_uses
    WHERE doc_id=? AND kind='adjust' AND status='active'`).get(doc.id).v);
  return { credit, debit, paid, advance, balance: money(doc.total + debit - credit - paid - advance) };
}

// Advances received against one sales order, and what is still to be paid on it.
function orderAdvances(db, order) {
  const refunds = db.prepare("SELECT COALESCE(SUM(amount),0) AS v FROM advance_uses WHERE advance_id=? AND kind='refund' AND status='active'");
  const rows = db.prepare("SELECT * FROM advances WHERE ref_doc_id=? AND direction='IN' AND status='active' ORDER BY adv_date, id")
    .all(order.id).map((a) => {
      const refunded = money(refunds.get(a.id).v);
      return { ...a, gross: money(a.amount + a.tds), refunded, held: money(a.amount + a.tds - refunded) };
    });
  const paid = money(rows.reduce((sum, a) => sum + a.held, 0));
  return { rows, paid, pending: money(Math.max(0, order.total - paid)) };
}

function progress(db, doc) {
  if (doc.status !== 'active') return doc.status === 'revised' ? 'Revised' : 'Cancelled';
  if (doc.doc_type === 'INVOICE' || doc.doc_type === 'GR') {
    const b = balanceOf(db, doc);
    if (b.balance < 0) return 'Refund due';
    if (b.balance === 0) return 'Paid';
    return b.paid > 0 || b.credit > 0 || b.advance > 0 ? 'Part paid' : 'Unpaid';
  }
  if (doc.returnable) {
    const lines = db.prepare('SELECT id, qty FROM doc_lines WHERE doc_id=?').all(doc.id);
    return lines.every((l) => returnedQty(db, l.id) >= l.qty) ? 'Returned' : 'Pending return';
  }
  if (doc.doc_type === 'DC') {
    const lines = db.prepare('SELECT id, qty FROM doc_lines WHERE doc_id=?').all(doc.id);
    return lines.every((l) => usedQty(db, l.id, 'INVOICE') >= l.qty) ? 'Invoiced' : 'Not invoiced';
  }
  if (doc.doc_type === 'ORDER' || doc.doc_type === 'PO') {
    if (doc.closed) return 'Completed';
    const lines = db.prepare('SELECT id, qty FROM doc_lines WHERE doc_id=?').all(doc.id);
    const done = (l) => (doc.doc_type === 'ORDER' ? invoiced(db, l.id) : usedQty(db, l.id, 'GR'));
    return lines.every((l) => done(l) >= l.qty) ? 'Completed' : 'Pending';
  }
  if (doc.doc_type === 'ENQ') return doc.closed ? 'Closed' : activeChildren(db, doc.id).length ? 'Quoted' : 'Open';
  if (doc.doc_type === 'QUOTE') return activeChildren(db, doc.id).length ? 'Ordered' : 'Open';
  if (doc.doc_type === 'PI') return 'Issued';
  return { CGR: 'Received', SDC: 'Delivered' }[doc.doc_type] || 'Posted';
}

// preTax: percent added on the amount before GST and other taxes are worked out on it.
// An offer (keepCodes) may name items that are not in the Items list; later documents keep those numbers.
function computeLines(db, input, preTax = 0, keepCodes = false) {
  const lines = (input || []).filter((l) => l.part_id || text(l.description) || (keepCodes && text(l.part_no)));
  if (!lines.length) fail('Add at least one item');
  return lines.map((l, i) => {
    const at = `Line ${i + 1}:`;
    let part = null;
    if (l.part_id) part = db.prepare('SELECT * FROM parts WHERE id=?').get(l.part_id) || fail(`${at} item not found`);
    const q = qty(num(l.qty, `${at} quantity`));
    if (q <= 0) fail(`${at} quantity must be more than zero`);
    const rate = num(l.rate, `${at} rate`);
    const discount = num(l.discount_pct, `${at} discount`, { max: 100 });
    const taxPct = num(l.tax_percent, `${at} tax %`, { max: 100 });
    const taxable = money(q * rate * (1 - discount / 100));
    const base = taxable * (1 + preTax / 100);
    const tax = money((base * taxPct) / 100);
    // A second, separate tax (cess and the like) on the same line.
    const tax2Name = text(l.tax2_name);
    const tax2Pct = tax2Name ? num(l.tax2_percent, `${at} ${tax2Name} %`, { max: 100 }) : 0;
    const tax2 = money((base * tax2Pct) / 100);
    const typed = !part && (keepCodes || l.source_line_id) ? text(l.part_no) : null;
    return {
      id: Number(l.id) || null, line_no: i + 1, part_id: part ? part.id : null, part_no: part ? part.part_no : typed,
      description: text(l.description) || (part ? part.name : typed), hsn: text(l.hsn), uom: text(l.uom) || (part && part.uom),
      qty: q, rate, discount_pct: discount, tax_percent: taxPct, taxable, tax_amount: tax,
      tax2_name: tax2Pct ? tax2Name : null, tax2_percent: tax2Pct, tax2_amount: tax2, same_item: l.same_item ? 1 : 0,
      amount: money(taxable + tax + tax2), source_line_id: l.source_line_id || null, remarks: text(l.remarks),
      track_stock: part ? part.track_stock : 0,
    };
  });
}

// Freight, packing and the like: added to the bill, with or without GST.
function computeCharges(input, preTax = 0) {
  return (input || []).filter((c) => text(c.description) || Number(c.amount)).map((c) => {
    const description = text(c.description) || fail('Describe each extra charge');
    const amount = money(num(c.amount, `${description} amount`));
    if (amount <= 0) fail(`${description}: enter the amount`);
    const pct = num(c.tax_percent, `${description} tax %`, { max: 100 });
    return { description, amount, tax_percent: pct, tax_amount: money((amount * (1 + preTax / 100) * pct) / 100) };
  });
}

// Free tables typed into a quotation: at most 10 rows of 5 columns each.
function cleanTables(input) {
  return (input || []).map((t) => {
    const rows = (t.rows || []).map((r) => r.map((c) => text(c) || ''));
    if (rows.length > 10 || rows.some((r) => r.length > 5)) fail('A table can have at most 10 rows and 5 columns');
    return { title: text(t.title) || '', rows };
  }).filter((t) => t.title || t.rows.some((r) => r.some(Boolean)));
}

function partyFields(db, type, data, company) {
  const spec = TYPES[type];
  const table = `${spec.party}s`;
  const id = data[`${spec.party}_id`];
  let master = null;
  if (id) master = db.prepare(`SELECT * FROM ${table} WHERE id=?`).get(id) || fail('Party not found');
  // A name may simply be typed. A name already in the list is that record; a new one is added
  // to the list only when asked for.
  const typed = !master ? text(data.party_name) : null;
  if (typed) master = db.prepare(`SELECT * FROM ${table} WHERE name=?`).get(typed) || null;
  if (typed && !master && data.save_party) {
    const own = spec.party === 'customer' ? { shipping_address: 'ship_address', person_incharge: 'party_contact' } : { contact_person: 'party_contact' };
    const columns = { address: 'party_address', gstin: 'party_gstin', state: 'party_state', state_code: 'party_state_code', ...own };
    const added = db.prepare(`INSERT INTO ${table} (name,${Object.keys(columns).join(',')}) VALUES (?${',?'.repeat(Object.keys(columns).length)})`)
      .run(typed, ...Object.values(columns).map((k) => text(data[k])));
    master = db.prepare(`SELECT * FROM ${table} WHERE id=?`).get(added.lastInsertRowid);
  }
  const name = master ? master.name : typed || fail(`Choose a ${spec.party} or type a name`);
  const pick = (key, masterKey) => (data[key] !== undefined ? text(data[key]) : text(master && master[masterKey]));
  const stateCode = pick('party_state_code', 'state_code');
  const ownCode = text(company.state_code);
  return {
    customer_id: spec.party === 'customer' && master ? master.id : null,
    supplier_id: spec.party === 'supplier' && master ? master.id : null,
    party_name: name,
    party_address: pick('party_address', 'address'),
    ship_address: pick('ship_address', 'shipping_address'),
    party_gstin: pick('party_gstin', 'gstin'),
    party_state: pick('party_state', 'state'),
    party_state_code: stateCode,
    party_contact: pick('party_contact', spec.party === 'customer' ? 'person_incharge' : 'contact_person'),
    inter_state: stateCode && ownCode && stateCode !== ownCode ? 1 : 0,
  };
}

// Cancel a document's stock effect by adding opposite movements.
function reverseStock(db, doc, moveDate) {
  const rows = db.prepare(`SELECT part_id, SUM(qty) AS q, SUM(qty*unit_cost)/NULLIF(SUM(qty),0) AS cost
    FROM stock_moves WHERE doc_id=? AND reason NOT LIKE '%JOBRETURN' GROUP BY part_id`).all(doc.id);
  rows.filter((r) => qty(r.q) !== 0).forEach((r) => addMove(db, {
    part_id: r.part_id, move_date: moveDate, qty: -r.q, unit_cost: r.cost || 0,
    reason: `REVERSE ${{ CGR: 'CUSTGR', SDC: 'DC' }[doc.doc_type] || doc.doc_type}`, doc_id: doc.id,
  }));
  return rows.map((r) => r.part_id);
}

function assertStock(db, before) {
  before.forEach((was, partId) => {
    const now = onHand(db, partId);
    if (now < 0 && now < was) {
      const p = db.prepare('SELECT part_no, uom FROM parts WHERE id=?').get(partId);
      fail(`Not enough stock of ${p.part_no}: ${was} ${p.uom} in stock, short by ${qty(-now)}`);
    }
  });
}

const snapshot = (db, ids, into = new Map()) => {
  ids.filter(Boolean).forEach((id) => { if (!into.has(id)) into.set(id, onHand(db, id)); });
  return into;
};

function save(db, data) {
  const type = data.doc_type;
  const spec = TYPES[type] || fail('Unknown document type');
  return tx(db, () => {
    const company = settings(db)['settings.get']().company;
    const options = settings(db)['settings.get']().options;
    const docDate = date(data.doc_date, 'Date');
    const old = data.id ? getDoc(db, data.id) : null;
    if (old && old.doc_type !== type) fail('Document type cannot change');
    if (old && old.status !== 'active') fail(`${old.doc_no} is ${old.status} and cannot be changed`);
    const revising = !!(old && data.revise && type === 'QUOTE');
    // A revision replaces the quotation, so it is only possible while nothing is built on it.
    if (revising) assertEditable(db, old);
    // Receipts and invoices take their sources from the lines instead of one header source.
    const sourceId = spec.manySources ? null : old ? old.source_id : data.source_id || null;

    let source = null;
    if (sourceId) {
      source = getDoc(db, sourceId);
      if (!allowedSource(spec, source.doc_type)) fail('Wrong source document');
      if (source.status !== 'active') fail(`${source.doc_no} is ${source.status}`);
      if (!old && source.closed) fail(`${source.doc_no} is marked completed. Reopen it first.`);
      if (docDate < source.doc_date) fail(`Date cannot be before ${source.doc_no} (${source.doc_date})`);
    } else if (spec.needsSource) {
      fail('This note must be raised from the original document');
    }

    const header = partyFields(db, type, data, company);
    if (source && !sameParty(source, header, `${spec.party}_id`)) {
      if (!(['QUOTE', 'ENQ'].includes(source.doc_type) && source.customer_id === null)) fail(`Party must match ${source.doc_no}`);
    }
    if (source && spec.needsSource) header.inter_state = source.inter_state; // tax split follows the original
    HEADER_TEXT.forEach((f) => { header[f] = text(data[f]); });
    // Who referred the business follows it along, even onto documents that do not show it.
    header.referred_by = data.referred_by !== undefined ? text(data.referred_by) : (old || source)?.referred_by ?? null;
    header.payment_terms_days = data.payment_terms_days === '' || data.payment_terms_days === undefined
      || data.payment_terms_days === null ? null : num(data.payment_terms_days, 'Payment terms');
    if (!header.due_date && header.payment_terms_days !== null && ['INVOICE', 'GR', 'PO'].includes(type) /* documents with something to pay or deliver */) {
      header.due_date = new Date(Date.parse(docDate) + header.payment_terms_days * 86400000).toISOString().slice(0, 10);
    }
    header.affects_stock = spec.stock && (!spec.optionalStock || data.affects_stock) ? 1 : 0;
    header.source_id = sourceId;
    header.returnable = ['DC', 'SDC'].includes(type) && data.returnable ? 1 : 0;
    if (header.returnable && sourceId) fail('A returnable challan cannot be made from an order');
    header.doc_date = docDate;

    const held = old && !revising ? dependants(db, old) : { any: false };
    const partyKey = `${spec.party}_id`;
    if (held.any && !sameParty(old, header, partyKey)) {
      fail(`${old.doc_no} already has entries against it, so the ${spec.party} cannot be changed`);
    }
    if (held.first && docDate > held.first) fail(`Date cannot be after ${held.first}, when this was first used`);
    if (held.any && header.returnable !== old.returnable) fail(`${old.doc_no} already has entries against it, so returnable cannot be changed`);

    header.pre_tax_name = text(data.pre_tax_name);
    header.pre_tax_percent = header.pre_tax_name ? num(data.pre_tax_percent, `${header.pre_tax_name} %`, { max: 100 }) : 0;
    if (!header.pre_tax_percent) header.pre_tax_name = null;
    // A service order has no items, so nothing on it or on its bill can reach stock.
    header.service = ['PO', 'GR', 'SDN'].includes(type) && data.service ? 1 : 0;
    const series = type === 'PO' && header.service ? 'SPO' : spec.series || type;
    const lines = computeLines(db, header.service && type === 'PO' ? (data.lines || []).map((l) => ({ ...l, part_id: null })) : data.lines, header.pre_tax_percent,
      ['ENQ', 'QUOTE', 'PI'].includes(type));
    header.subtotal = money(lines.reduce((s, l) => s + l.taxable, 0));
    const charges = computeCharges(data.charges, header.pre_tax_percent);
    const tables = type === 'QUOTE' ? cleanTables(data.extra_tables) : [];
    header.charges = charges.length ? JSON.stringify(charges) : null;
    header.charges_total = money(charges.reduce((s, c) => s + c.amount, 0));
    header.tax_total = money(lines.reduce((s, l) => s + l.tax_amount, 0) + charges.reduce((s, c) => s + c.tax_amount, 0));
    header.other_tax_total = money(lines.reduce((s, l) => s + l.tax2_amount, 0));
    header.pre_tax_total = money(((header.subtotal + header.charges_total) * header.pre_tax_percent) / 100);
    header.extra_tables = tables.length ? JSON.stringify(tables) : null;
    header.price_options = type === 'QUOTE' && data.price_options ? 1 : 0;
    const exact = money(header.subtotal + header.charges_total + header.pre_tax_total + header.tax_total + header.other_tax_total);
    header.total = options.round_off ? Math.round(exact) : exact;
    header.round_off = money(header.total - exact);

    const affected = new Map();
    // POs this receipt already used stay usable even if marked completed since.
    const alreadyLinked = new Set(old ? sourceNumbers(db, old.id) : []);
    let id;
    if (old && !revising) {
      id = old.id;
      snapshot(db, db.prepare('SELECT DISTINCT part_id FROM stock_moves WHERE doc_id=?').all(id).map((r) => r.part_id), affected);
      reverseStock(db, old, docDate);
      // Lines keep their ids, so whatever was made from this document stays linked to it.
      const before = db.prepare('SELECT * FROM doc_lines WHERE doc_id=?').all(id);
      const spare = new Set(before.map((l) => l.id));
      lines.forEach((l) => { if (!spare.delete(l.id)) l.id = null; });
      assertLinesKept(db, old, before, lines);
      db.exec('PRAGMA defer_foreign_keys = ON'); // the kept lines are written back before the commit
      const unlink = db.prepare('UPDATE doc_lines SET source_line_id=NULL WHERE source_line_id=?');
      spare.forEach((lineId) => unlink.run(lineId));
      db.prepare("DELETE FROM challan_returns WHERE doc_id=? AND status<>'active'").run(id);
      db.prepare('DELETE FROM doc_lines WHERE doc_id=?').run(id);
      const cols = Object.keys(header);
      db.prepare(`UPDATE documents SET ${cols.map((c) => `${c}=?`).join(',')} WHERE id=?`).run(...cols.map((c) => header[c]), id);
    } else {
      lines.forEach((l) => { l.id = null; });
      if (revising) {
        db.prepare("UPDATE documents SET status='revised' WHERE id=?").run(old.id);
        Object.assign(header, { doc_no: old.doc_no, revision: old.revision + 1 });
      } else {
        const typed = text(data.doc_no);
        header.doc_no = typed || settings.nextNumber(db, series, docDate);
        // A typed number may already have taken the next one in the series.
        const exists = db.prepare('SELECT 1 FROM documents WHERE doc_type=? AND doc_no=?');
        while (!typed && exists.get(type, header.doc_no)) header.doc_no = settings.nextNumber(db, series, docDate);
        if (exists.get(type, header.doc_no)) fail(`Number ${header.doc_no} is already used`);
      }
      header.doc_type = type;
      const cols = Object.keys(header);
      id = Number(db.prepare(`INSERT INTO documents (${cols.join(',')}) VALUES (${cols.map(() => '?').join(',')})`)
        .run(...cols.map((c) => header[c])).lastInsertRowid);
    }

    const cols = ['id', 'line_no', 'part_id', 'part_no', 'description', 'hsn', 'uom', 'qty', 'rate', 'discount_pct',
      'tax_percent', 'taxable', 'tax_amount', 'amount', 'source_line_id', 'remarks', 'tax2_name', 'tax2_percent', 'tax2_amount', 'same_item'];
    const insert = db.prepare(`INSERT INTO doc_lines (doc_id,${cols.join(',')}) VALUES (?,${cols.map(() => '?').join(',')})`);
    snapshot(db, lines.map((l) => l.part_id), affected);
    // Items already sent out on the challans being billed must come in through the challan's own lines.
    const onChallan = new Map();
    lines.forEach((l) => {
      const linked = type === 'INVOICE' && l.source_line_id ? sourceLine(db, l.source_line_id) : null;
      if (linked?.doc_type !== 'DC') return;
      db.prepare('SELECT part_id FROM doc_lines WHERE doc_id=?').all(linked.doc_id).forEach((x) => onChallan.set(x.part_id, linked.doc_no));
    });
    // Lines that keep their id go in first, so a new line cannot be given one of those ids.
    [...lines].sort((a, b) => !a.id - !b.id).forEach((l) => {
      let from = null;
      if (l.source_line_id && spec.manySources) {
        const party = `${spec.party}_id`;
        from = sourceLine(db, l.source_line_id) || fail(`Line ${l.line_no}: the source line no longer exists`);
        if (!allowedSource(spec, from.doc_type)) fail(`Line ${l.line_no}: wrong source document`);
        if (from.status !== 'active') fail(`${from.doc_no} is ${from.status}`);
        if (from.returnable) fail(`${from.doc_no} is returnable. Its goods come back and are not billed.`);
        if (from.closed && !alreadyLinked.has(from.doc_no)) fail(`${from.doc_no} is marked completed. Reopen it first.`);
        if (!sameParty(from, header, party)) fail(`${from.doc_no} belongs to another ${spec.party}`);
        if (from.part_id !== l.part_id) fail(`Line ${l.line_no}: item differs from ${from.doc_no}`);
        if (docDate < from.doc_date) fail(`Date cannot be before ${from.doc_no} (${from.doc_date})`);
        if (!header.source_id) {
          header.source_id = from.doc_id;
          db.prepare('UPDATE documents SET source_id=? WHERE id=?').run(from.doc_id, id);
        }
      } else if (l.source_line_id) {
        from = db.prepare('SELECT * FROM doc_lines WHERE id=? AND doc_id=?').get(l.source_line_id, sourceId)
          || fail(`Line ${l.line_no}: does not belong to the source document`);
        if (from.part_id !== l.part_id) fail(`Line ${l.line_no}: item differs from ${source.doc_no}`);
      } else if (spec.needsSource && header.affects_stock) {
        fail(`Line ${l.line_no}: only items on ${source.doc_no} can be returned`);
      }
      const delivered = from?.doc_type === 'DC';
      if (!from && l.part_id && l.track_stock && onChallan.has(l.part_id)) {
        fail(`Line ${l.line_no}: ${l.part_no} already left stock on ${onChallan.get(l.part_id)}. Keep the line loaded from the challan.`);
      }
      insert.run(id, ...cols.map((c) => l[c]));

      if (from && type === 'INVOICE') {
        const used = from.doc_type === 'ORDER' ? fulfilled(db, from.id) : usedQty(db, from.id, 'INVOICE');
        if (used > from.qty) fail(`Line ${l.line_no}: quantity is more than the ${qty(from.qty - (used - l.qty))} pending on ${from.doc_no}`);
      } else if (from && (spec.capQty || (spec.needsSource && header.affects_stock))) {
        const used = source.doc_type === 'ORDER' ? fulfilled(db, from.id) : usedQty(db, from.id, type, spec.needsSource);
        if (used > from.qty) {
          fail(`Line ${l.line_no}: quantity is more than the ${qty(from.qty - (used - l.qty))} pending on ${source.doc_no}`);
        }
      }
      if (header.affects_stock && l.part_id && l.track_stock && !(delivered && from)) {
        // Goods returned by a customer come back at no new cost; receipts carry the net purchase rate.
        addMove(db, {
          part_id: l.part_id, move_date: docDate, qty: spec.stock * l.qty, doc_id: id,
          unit_cost: type === 'GR' ? l.taxable / l.qty : type === 'CGR' ? avgCost(db, l.part_id) : 0,
          reason: type === 'CGR' ? 'CUSTGR' : type === 'SDC' ? 'DC' : type,
        });
      }
    });
    assertStock(db, affected);

    const doc = getDoc(db, id);
    if (type === 'CN' || type === 'SDN') {
      const b = balanceOf(db, source);
      if (b.credit > money(source.total + b.debit)) fail(`Notes cannot exceed the value of ${source.doc_no}`);
    }
    if (old && (type === 'INVOICE' || type === 'GR')) {
      const b = balanceOf(db, doc);
      if (b.credit > money(doc.total + b.debit)) fail(`The notes against ${doc.doc_no} are more than this new total`);
    }
    if (revising) removeVoucher(db, 'DOC', old.id);
    postDocument(db, doc);
    // Payments follow the bill to whichever account it now stands in.
    if (old) db.prepare('SELECT * FROM payments WHERE doc_id=?').all(id).forEach((p) => postPayment(db, p, doc));
    const excess = [];
    if (type === 'GR') {
      lines.filter((l) => l.source_line_id).forEach((l) => {
        const from = sourceLine(db, l.source_line_id);
        const over = qty(usedQty(db, from.id, 'GR') - from.qty);
        if (over > 0) excess.push({ part_no: l.part_no || l.description, po_no: from.doc_no, qty: Math.min(over, l.qty), uom: l.uom });
      });
    }
    return { id, doc_no: doc.doc_no, excess };
  });
}

const tracked = (db, partId) => !!partId && !!db.prepare('SELECT track_stock FROM parts WHERE id=?').get(partId).track_stock;

function services(db) {
  // Documents of the given types that a later one can still be raised from.
  const openSources = (types, partyKey, partyId, except, pendingOf) => db.prepare(`SELECT * FROM documents
      WHERE doc_type IN (${types.map(() => '?').join(',')}) AND status='active' AND returnable=0 ${partyId ? `AND ${partyKey}=?` : ''}
      ORDER BY doc_date, id`).all(...types, ...(partyId ? [partyId] : []))
    .map((d) => ({
      id: d.id, doc_no: d.doc_no, doc_date: d.doc_date, party_id: d[partyKey], party_name: d.party_name, ref_no: d.ref_no, closed: d.closed, referred_by: d.referred_by,
      pre_tax_name: d.pre_tax_name, pre_tax_percent: d.pre_tax_percent,
      lines: db.prepare('SELECT * FROM doc_lines WHERE doc_id=? ORDER BY line_no').all(d.id).map((l) => {
        const pending = pendingOf(l, d.doc_type);
        const { id, doc_id: unused, ...rest } = l;
        return { ...rest, qty: pending, pending, po_no: d.doc_no, source_line_id: id };
      }).filter((l) => l.qty > 0),
    }))
    // One marked completed is offered only to the document that already uses it.
    .filter((d) => d.lines.length && (!d.closed || (except && sourceNumbers(db, except).includes(d.doc_no))));

  const get = ({ id }) => {
    const doc = getDoc(db, id);
    doc.lines = db.prepare('SELECT * FROM doc_lines WHERE doc_id=? ORDER BY line_no').all(id);
    doc.progress = progress(db, doc);
    doc.charges = JSON.parse(doc.charges || '[]');
    doc.extra_tables = JSON.parse(doc.extra_tables || '[]');
    if (doc.source_id) {
      const source = getDoc(db, doc.source_id);
      Object.assign(doc, { source_no: source.doc_no, source_type: source.doc_type });
    }
    if (doc.doc_type === 'GR' || doc.doc_type === 'INVOICE') {
      doc.source_no = sourceNumbers(db, id).join(', ') || doc.source_no;
      doc.lines.forEach((l) => {
        if (!l.source_line_id) return;
        const from = sourceLine(db, l.source_line_id);
        const used = from.doc_type === 'ORDER' ? fulfilled(db, from.id, id) : usedQty(db, from.id, doc.doc_type, false, id);
        Object.assign(l, { po_no: from.doc_no, pending: Math.max(0, qty(from.qty - used)) });
      });
    }
    if (doc.returnable) {
      doc.lines.forEach((l) => Object.assign(l, { returned: returnedQty(db, l.id), pending: qty(l.qty - returnedQty(db, l.id)) }));
      doc.returns = db.prepare(`SELECT r.*, l.part_no, l.description, l.uom FROM challan_returns r JOIN doc_lines l ON l.id=r.line_id
        WHERE r.doc_id=? AND r.status='active' ORDER BY r.return_date, r.id`).all(id);
    }
    if (doc.doc_type === 'INVOICE' || doc.doc_type === 'GR') Object.assign(doc, balanceOf(db, doc));
    if (doc.doc_type === 'ORDER') {
      const advance = orderAdvances(db, doc);
      Object.assign(doc, { advance_paid: advance.paid, advance_pending: advance.pending });
    }
    if (doc.doc_type === 'INVOICE' || doc.doc_type === 'GR') {
      doc.advance_uses = db.prepare(`SELECT u.*, a.adv_no FROM advance_uses u JOIN advances a ON a.id=u.advance_id
        WHERE u.doc_id=? AND u.kind='adjust' AND u.status='active' ORDER BY u.id`).all(id);
    }
    doc.related = [
      ...(doc.advance_uses || []).map((u) => u.adv_no),
      ...activeChildren(db, id).map((c) => c.doc_no),
      ...db.prepare("SELECT pay_no FROM payments WHERE doc_id=? AND status='active'").all(id).map((p) => p.pay_no),
    ];
    return doc;
  };

  return {
    'documents.save': (data) => save(db, data),
    'documents.get': get,

    'documents.list': ({ type }) => db.prepare('SELECT * FROM documents WHERE doc_type=? ORDER BY doc_date DESC, id DESC')
      .all(type).map((d) => ({
        ...d,
        progress: progress(db, d),
        po_nos: type === 'GR' ? sourceNumbers(db, d.id).join(', ') : undefined,
        balance: d.status === 'active' && (type === 'INVOICE' || type === 'GR') ? balanceOf(db, d).balance : null,
      })),

    // A new document pre-filled from an earlier one, with only the pending quantities.
    'documents.draftFrom': function draftFrom({ type, sourceId }) {
      const spec = TYPES[type] || fail('Unknown document type');
      let source = getDoc(db, sourceId);
      // Billing a proforma means billing its order; without an order its items are simply copied.
      let copyOnly = false;
      if (type === 'INVOICE' && source.doc_type === 'PI') {
        if (source.source_id && getDoc(db, source.source_id).doc_type === 'ORDER') source = getDoc(db, source.source_id);
        else copyOnly = true;
        if (source.doc_type === 'ORDER') return draftFrom({ type, sourceId: source.id });
      }
      if (!copyOnly && !allowedSource(spec, source.doc_type)) fail('Wrong source document');
      if (source.status !== 'active') fail(`${source.doc_no} is ${source.status}`);
      if (source.closed) fail(`${source.doc_no} is marked completed. Reopen it first.`);
      if (source.returnable) fail(`${source.doc_no} is returnable. Its goods come back and are not billed.`);
      const lines = db.prepare('SELECT * FROM doc_lines WHERE doc_id=? ORDER BY line_no').all(source.id)
        .map((l) => {
          let pending = l.qty;
          if (spec.capQty || spec.manySources) {
            pending = qty(l.qty - (source.doc_type === 'ORDER' ? fulfilled(db, l.id) : usedQty(db, l.id, type)));
          }
          const { id, doc_id: unused, ...rest } = l;
          return { ...rest, qty: pending, source_line_id: id, ...(spec.manySources ? { pending, po_no: source.doc_no } : {}) };
        })
        .filter((l) => l.qty > 0);
      if (!lines.length) {
        fail(`Nothing is pending on ${source.doc_no}${source.doc_type === 'ORDER' && type === 'INVOICE' ? '. If it was delivered on a challan, create the invoice from the challan.' : ''}`);
      }
      const draft = { doc_type: type, source_id: source.id, source_no: source.doc_no, source_type: source.doc_type, lines };
      ['customer_id', 'supplier_id', 'party_name', 'party_address', 'ship_address', 'party_gstin', 'party_state',
        'party_state_code', 'party_contact', 'payment_terms_days', 'payment_terms', 'delivery_terms', 'subject', 'referred_by', 'service', 'pre_tax_name', 'pre_tax_percent']
        .forEach((f) => { draft[f] = source[f]; });
      // Extra charges go with the first document made from the source, so they are not billed twice.
      draft.charges = !spec.needsSource && !activeChildren(db, source.id).length ? JSON.parse(source.charges || '[]') : [];
      if (type === 'ORDER') Object.assign(draft, { ref_no: '', ref_date: '' });
      if (type === 'INVOICE') Object.assign(draft, { ref_no: source.ref_no, ref_date: source.ref_date });
      if (type === 'QUOTE') {
        // The customer's own enquiry reference carries over; rates start from the part's sale rate.
        Object.assign(draft, { ref_no: source.ref_no, ref_date: source.ref_date });
        const priceOf = db.prepare('SELECT sale_rate, tax_percent FROM parts WHERE id=?');
        draft.lines = draft.lines.map((l) => {
          const part = l.part_id ? priceOf.get(l.part_id) : null;
          return { ...l, rate: part ? part.sale_rate : l.rate, tax_percent: part ? part.tax_percent : 18 };
        });
      }
      if (copyOnly) {
        delete draft.source_id;
        draft.lines = lines.map(({ source_line_id, pending, po_no, ...l }) => l);
      }
      return draft;
    },

    // Purchase orders that still have something to receive, with the pending lines.
    'documents.pendingPOs': ({ supplier_id, except }) => openSources(['PO'], 'supplier_id', supplier_id, except,
      (l) => qty(l.qty - usedQty(db, l.id, 'GR', false, except || 0))),

    // Orders, and challans, that still have something to invoice.
    'documents.pendingOrders': ({ customer_id, except }) => openSources(['ORDER', 'DC'], 'customer_id', customer_id, except,
      (l, type) => qty(l.qty - (type === 'ORDER' ? fulfilled(db, l.id, except || 0) : usedQty(db, l.id, 'INVOICE', false, except || 0)))),

    // Goods coming back from a job worker or customer against a returnable challan.
    'documents.returnGoods': ({ id, return_date, note, lines }) => tx(db, () => {
      const doc = getDoc(db, id);
      if (doc.status !== 'active' || !doc.returnable) fail('This is not an open returnable challan');
      date(return_date, 'Return date');
      if (return_date < doc.doc_date) fail(`Return date cannot be before ${doc.doc_date}`);
      const given = (lines || []).map((l) => ({ ...l, qty: qty(num(l.qty, 'Returned quantity')) })).filter((l) => l.qty > 0);
      if (!given.length) fail('Enter the quantity that came back');
      given.forEach((entry) => {
        const line = db.prepare('SELECT * FROM doc_lines WHERE id=? AND doc_id=?').get(entry.line_id, id) || fail('Line not found');
        const pending = qty(line.qty - returnedQty(db, line.id));
        if (entry.qty > pending) fail(`Only ${pending} ${line.uom || ''} of ${line.part_no || line.description} is still out`);
        db.prepare('INSERT INTO challan_returns (doc_id,line_id,return_date,qty,note) VALUES (?,?,?,?,?)')
          .run(id, line.id, return_date, entry.qty, text(note));
        if (tracked(db, line.part_id)) {
          addMove(db, { part_id: line.part_id, move_date: return_date, qty: entry.qty, unit_cost: 0, reason: 'JOBRETURN', doc_id: id });
        }
      });
      return true;
    }),

    'documents.undoReturn': ({ id }) => tx(db, () => {
      const row = db.prepare("SELECT * FROM challan_returns WHERE id=? AND status='active'").get(id) || fail('This return was already undone');
      const line = db.prepare('SELECT * FROM doc_lines WHERE id=?').get(row.line_id);
      db.prepare("UPDATE challan_returns SET status='cancelled' WHERE id=?").run(id);
      if (tracked(db, line.part_id)) {
        const before = snapshot(db, [line.part_id]);
        addMove(db, { part_id: line.part_id, move_date: row.return_date, qty: -row.qty, unit_cost: 0, reason: 'REVERSE JOBRETURN', doc_id: row.doc_id });
        assertStock(db, before);
      }
      return true;
    }),

    // Seal and signature on one printout. Changes nothing else, so it is allowed on locked documents too.
    'documents.setMarks': ({ id, seal, signature }) => {
      getDoc(db, id);
      db.prepare('UPDATE documents SET mark_seal=?, mark_signature=? WHERE id=?').run(seal ? 1 : 0, signature ? 1 : 0, id);
      return true;
    },

    // Mark an order or PO completed even though something is still pending, or reopen it.
    'documents.close': ({ id, closed }) => {
      const doc = getDoc(db, id);
      if (!['ORDER', 'PO', 'ENQ'].includes(doc.doc_type)) fail('Only enquiries, orders and purchase orders can be marked completed');
      if (doc.status !== 'active') fail(`${doc.doc_no} is ${doc.status}`);
      db.prepare('UPDATE documents SET closed=? WHERE id=?').run(closed ? 1 : 0, id);
      return true;
    },

    'documents.cancel': ({ id }) => tx(db, () => {
      const doc = getDoc(db, id);
      assertEditable(db, doc);
      const affected = snapshot(db, db.prepare('SELECT DISTINCT part_id FROM stock_moves WHERE doc_id=?').all(id).map((r) => r.part_id));
      reverseStock(db, doc, doc.doc_date);
      assertStock(db, affected);
      db.prepare("UPDATE documents SET status='cancelled' WHERE id=?").run(id);
      removeVoucher(db, 'DOC', id);
      return true;
    }),
  };
}

module.exports = services;
Object.assign(module.exports, { assertEditable, snapshot, assertStock, balanceOf, getDoc, progress, usedQty, invoiced, returnedQty, orderAdvances });
