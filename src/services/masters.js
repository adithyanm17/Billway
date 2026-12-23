'use strict';
const { tx } = require('./db');
const { fail, text, num } = require('./util');

const MASTERS = {
  customers: {
    label: 'Customer', unique: 'name',
    text: ['name', 'segment', 'person_incharge', 'email', 'phone', 'alt_phone', 'address', 'shipping_address',
      'state', 'state_code', 'gstin', 'pan', 'classification', 'region'],
    num: [], bool: ['active'], required: { name: 'Customer name' },
  },
  suppliers: {
    label: 'Supplier', unique: 'name',
    text: ['name', 'contact_person', 'email', 'phone', 'address', 'state', 'state_code', 'gstin', 'pan',
      'bank_details', 'item_supplying', 'notes'],
    num: ['payment_terms_days', 'lead_time_days'], bool: ['active'], required: { name: 'Supplier name' },
  },
  parts: {
    label: 'Item', unique: 'part_no',
    text: ['part_no', 'name', 'description', 'category', 'part_type', 'uom', 'hsn', 'drawing_no', 'revision'],
    num: ['sale_rate', 'purchase_rate', 'safety_stock'], bool: ['track_stock', 'active'],
    required: { part_no: 'Item number', name: 'Item name', uom: 'Unit' },
  },
};



module.exports = (db) => {
  const spec = (kind) => MASTERS[kind] || fail('Unknown master');

  return {
    'masters.list': ({ kind }) => {
      const m = spec(kind);
      return db.prepare(`SELECT * FROM ${kind} ORDER BY ${m.unique}`).all();
    },

    'masters.save': ({ kind, data }) => tx(db, () => {
      const m = spec(kind);
      const row = {};
      m.text.forEach((f) => { row[f] = text(data[f]); });
      m.num.forEach((f) => { row[f] = num(data[f], f.replaceAll('_', ' ')); });
      m.bool.forEach((f) => { row[f] = data[f] === false || data[f] === 0 ? 0 : 1; });
      Object.entries(m.required).forEach(([f, label]) => { if (!row[f]) fail(`${label} is required`); });
      if (row.gstin) row.gstin = row.gstin.toUpperCase();
      if (row.part_no) row.part_no = row.part_no.toUpperCase();

      const dupe = db.prepare(`SELECT id FROM ${kind} WHERE ${m.unique}=?`).get(row[m.unique]);
      if (dupe && dupe.id !== data.id) fail(`${m.label} "${row[m.unique]}" already exists`);

      const cols = Object.keys(row);
      if (data.id) {
        if (kind === 'parts') {
          const old = db.prepare('SELECT uom, track_stock FROM parts WHERE id=?').get(data.id);
          const moved = db.prepare('SELECT 1 FROM stock_moves WHERE part_id=? LIMIT 1').get(data.id);
          if (moved && (old.uom !== row.uom || old.track_stock !== row.track_stock)) {
            fail('Unit and stock tracking cannot change after the item has stock history');
          }
        }
        db.prepare(`UPDATE ${kind} SET ${cols.map((c) => `${c}=?`).join(',')} WHERE id=?`)
          .run(...cols.map((c) => row[c]), data.id);
        // The party's ledger follows a rename, so history stays in one account.
        if (kind !== 'parts') {
          const col = kind === 'customers' ? 'customer_id' : 'supplier_id';
          const ledger = db.prepare(`SELECT id FROM ledgers WHERE ${col}=?`).get(data.id);
          if (ledger) {
            const clash = db.prepare('SELECT id FROM ledgers WHERE name=? AND id<>?').get(row.name, ledger.id);
            const suffix = kind === 'customers' ? ' (Customer)' : ' (Supplier)';
            db.prepare('UPDATE ledgers SET name=? WHERE id=?').run(clash ? row.name + suffix : row.name, ledger.id);
          }
        }
        return data.id;
      }
      return Number(db.prepare(`INSERT INTO ${kind} (${cols.join(',')}) VALUES (${cols.map(() => '?').join(',')})`)
        .run(...cols.map((c) => row[c])).lastInsertRowid);
    }),

    'masters.delete': ({ kind, id }) => {
      spec(kind);
      try {
        db.prepare(`DELETE FROM ${kind} WHERE id=?`).run(id);
      } catch (e) {
        if (/FOREIGN KEY/i.test(e.message)) fail('This record is used in documents. Mark it inactive instead.');
        throw e;
      }
      return true;
    },
  };
};
