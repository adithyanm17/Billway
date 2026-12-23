'use strict';
// Read-only views over what already happened: purchases of a part, and every material transaction.
const { money, qty, fail, date } = require('./util');
const { monthsBetween } = require('./dashboard');

const NAMES = {
  GR: 'Goods receipt', CUSTGR: 'Customer receipt', INVOICE: 'Invoice', DC: 'Delivery challan', CN: 'Customer return',
  SDN: 'Return to supplier', ADJUST: 'Opening / correction', SCRAP: 'Scrapped', 'SCRAP RESTORED': 'Back from scrap',
  JOBRETURN: 'Returned on challan', 'REVERSE JOBRETURN': 'Return undone',
};
// Which transactions each choice of the type filter shows.
const GROUPS = {
  in: (r) => r.in > 0,
  out: (r) => r.out > 0,
  receipts: (r) => ['GR', 'CUSTGR'].includes(r.kind),
  invoiced: (r) => r.kind === 'INVOICE',
  challans: (r) => ['DC', 'JOBRETURN'].includes(r.kind),
  returns: (r) => ['CN', 'SDN'].includes(r.kind),
  scrap: (r) => r.kind.startsWith('SCRAP'),
  adjustments: (r) => r.kind === 'ADJUST',
};

function range(from, to) {
  date(from, 'From date');
  date(to, 'To date');
  if (from > to) fail('From date is after To date');
}

module.exports = (db) => ({
  // Every movement in a date range with the running balance of its part. Invoices raised from a challan
  // move nothing (the challan did) but are listed, so that billing can be traced too.
  'stock.transactions': ({ from, to, part_id, type }) => {
    range(from, to);
    const only = part_id ? 'AND m.part_id=?' : '';
    const moves = db.prepare(`SELECT m.id, m.move_date, m.part_id, m.qty, m.reason, m.note, m.doc_id, p.part_no, p.name, p.uom,
        d.doc_no, d.doc_type, d.party_name, d.returnable
      FROM stock_moves m JOIN parts p ON p.id=m.part_id LEFT JOIN documents d ON d.id=m.doc_id
      WHERE m.move_date<=? ${only} ORDER BY m.move_date, m.id`).all(to, ...(part_id ? [part_id] : []));

    const balance = new Map();
    let opening = 0;
    const rows = [];
    moves.forEach((m) => {
      const now = qty((balance.get(m.part_id) || 0) + m.qty);
      balance.set(m.part_id, now);
      if (m.move_date < from) {
        opening = qty(opening + m.qty);
        return;
      }
      const reversal = m.reason.startsWith('REVERSE ') && m.reason !== 'REVERSE JOBRETURN';
      const kind = reversal ? m.reason.slice(8) : m.reason;
      const name = kind === 'DC' && m.returnable ? 'Returnable challan' : NAMES[kind] || kind;
      rows.push({
        order: m.id, date: m.move_date, part_id: m.part_id, part_no: m.part_no, part_name: m.name, uom: m.uom, kind,
        type: reversal ? `${name} (reversed)` : name, doc_id: m.doc_id, doc_type: m.doc_type, doc_no: m.doc_no || '',
        party: m.party_name || '', in: m.qty > 0 ? m.qty : 0, out: m.qty < 0 ? -m.qty : 0, billed: 0, balance: now, note: m.note || '',
      });
    });

    const billed = db.prepare(`SELECT l.qty, l.part_id, p.part_no, p.name, p.uom, d.id AS doc_id, d.doc_no, d.doc_date, d.party_name,
        c.doc_no AS challan
      FROM doc_lines l JOIN documents d ON d.id=l.doc_id JOIN parts p ON p.id=l.part_id
      JOIN doc_lines s ON s.id=l.source_line_id JOIN documents c ON c.id=s.doc_id
      WHERE d.doc_type='INVOICE' AND d.status='active' AND c.doc_type='DC' AND p.track_stock=1 AND d.doc_date BETWEEN ? AND ?
      ${part_id ? 'AND l.part_id=?' : ''}`).all(from, to, ...(part_id ? [part_id] : []));
    billed.forEach((l) => rows.push({
      order: Number.MAX_SAFE_INTEGER, date: l.doc_date, part_id: l.part_id, part_no: l.part_no, part_name: l.name, uom: l.uom,
      kind: 'INVOICE', type: 'Invoiced from challan', doc_id: l.doc_id, doc_type: 'INVOICE', doc_no: l.doc_no, party: l.party_name,
      in: 0, out: 0, billed: l.qty, balance: null, note: `Left stock on ${l.challan}`,
    }));

    // Totals cover all movements of the period, whatever the type filter shows.
    const totalIn = qty(rows.reduce((s, r) => s + r.in, 0));
    const totalOut = qty(rows.reduce((s, r) => s + r.out, 0));
    const shown = rows.filter(GROUPS[type] || (() => true)).sort((a, b) => a.date.localeCompare(b.date) || a.order - b.order);
    return {
      rows: shown,
      // Adding up quantities only means something for one part.
      summary: part_id ? { opening, in: totalIn, out: totalOut, closing: qty(opening + totalIn - totalOut) } : null,
    };
  },

  // What was bought of one part: each receipt line, with totals by month and by supplier. Values are before GST.
  'purchases.history': ({ part_id, from, to }) => {
    range(from, to);
    const part = db.prepare('SELECT * FROM parts WHERE id=?').get(part_id || 0) || fail('Choose an item');
    const rows = db.prepare(`SELECT d.id AS doc_id, d.doc_no, d.doc_date, d.party_name AS supplier, l.qty, l.uom, l.rate, l.discount_pct,
        l.taxable AS value, po.doc_no AS po_no
      FROM doc_lines l JOIN documents d ON d.id=l.doc_id LEFT JOIN doc_lines s ON s.id=l.source_line_id
      LEFT JOIN documents po ON po.id=s.doc_id
      WHERE d.doc_type='GR' AND d.status='active' AND l.part_id=? AND d.doc_date BETWEEN ? AND ?
      ORDER BY d.doc_date DESC, d.id DESC`).all(part.id, from, to);

    const total = (list) => ({ qty: qty(list.reduce((s, r) => s + r.qty, 0)), value: money(list.reduce((s, r) => s + r.value, 0)) });
    const all = total(rows);
    const returned = db.prepare(`SELECT COALESCE(SUM(l.qty),0) AS q FROM doc_lines l JOIN documents d ON d.id=l.doc_id
      WHERE d.doc_type='SDN' AND d.status='active' AND d.affects_stock=1 AND l.part_id=? AND d.doc_date BETWEEN ? AND ?`)
      .get(part.id, from, to).q;
    const rates = rows.map((r) => r.value / r.qty);
    return {
      part: { id: part.id, part_no: part.part_no, name: part.name, uom: part.uom },
      rows,
      summary: {
        ...all, bills: rows.length, returned: qty(returned),
        average_rate: all.qty ? money(all.value / all.qty) : 0,
        last_rate: rows.length ? money(rates[0]) : 0, last_supplier: rows[0]?.supplier || '', last_date: rows[0]?.doc_date || '',
        lowest_rate: rows.length ? money(Math.min(...rates)) : 0, highest_rate: rows.length ? money(Math.max(...rates)) : 0,
      },
      months: monthsBetween(from, to).map((month) => ({ month, ...total(rows.filter((r) => r.doc_date.startsWith(month))) })),
      suppliers: [...new Set(rows.map((r) => r.supplier))]
        .map((name) => ({ name, ...total(rows.filter((r) => r.supplier === name)) })).sort((a, b) => b.value - a.value),
    };
  },
});
