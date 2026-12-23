'use strict';
const fs = require('node:fs');
const { DatabaseSync } = require('node:sqlite');

const SCHEMA = `
CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY, value TEXT);

CREATE TABLE IF NOT EXISTS number_series (
  doc_type TEXT PRIMARY KEY, label TEXT NOT NULL, format TEXT NOT NULL,
  padding INTEGER NOT NULL DEFAULT 4, yearly INTEGER NOT NULL DEFAULT 1
);
CREATE TABLE IF NOT EXISTS number_counters (
  doc_type TEXT NOT NULL REFERENCES number_series(doc_type),
  period TEXT NOT NULL, next_no INTEGER NOT NULL, PRIMARY KEY (doc_type, period)
);

CREATE TABLE IF NOT EXISTS customers (
  id INTEGER PRIMARY KEY, name TEXT NOT NULL UNIQUE COLLATE NOCASE,
  segment TEXT, person_incharge TEXT, email TEXT, phone TEXT, alt_phone TEXT,
  address TEXT, shipping_address TEXT, state TEXT, state_code TEXT,
  gstin TEXT, pan TEXT, classification TEXT, region TEXT, active INTEGER NOT NULL DEFAULT 1
);
CREATE TABLE IF NOT EXISTS suppliers (
  id INTEGER PRIMARY KEY, name TEXT NOT NULL UNIQUE COLLATE NOCASE,
  contact_person TEXT, email TEXT, phone TEXT, address TEXT, state TEXT, state_code TEXT,
  gstin TEXT, pan TEXT, bank_details TEXT, item_supplying TEXT,
  payment_terms_days INTEGER, lead_time_days INTEGER, notes TEXT, active INTEGER NOT NULL DEFAULT 1
);
CREATE TABLE IF NOT EXISTS parts (
  id INTEGER PRIMARY KEY, part_no TEXT NOT NULL UNIQUE COLLATE NOCASE, name TEXT NOT NULL,
  description TEXT, category TEXT, part_type TEXT, uom TEXT NOT NULL DEFAULT 'Nos', hsn TEXT,
  drawing_no TEXT, revision TEXT, sale_rate REAL NOT NULL DEFAULT 0, purchase_rate REAL NOT NULL DEFAULT 0,
  tax_percent REAL NOT NULL DEFAULT 18, safety_stock REAL NOT NULL DEFAULT 0,
  track_stock INTEGER NOT NULL DEFAULT 1, active INTEGER NOT NULL DEFAULT 1
);

CREATE TABLE IF NOT EXISTS part_images (
  id INTEGER PRIMARY KEY, part_id INTEGER NOT NULL REFERENCES parts(id) ON DELETE CASCADE, data TEXT NOT NULL
);

-- One table for every business document. Parties and source documents are real foreign keys;
-- the party_* columns are a snapshot so that old printouts do not change when a master is edited.
CREATE TABLE IF NOT EXISTS documents (
  id INTEGER PRIMARY KEY,
  doc_type TEXT NOT NULL, -- validated by the documents service
  doc_no TEXT NOT NULL, revision INTEGER NOT NULL DEFAULT 0, doc_date TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active','cancelled','revised')),
  customer_id INTEGER REFERENCES customers(id), supplier_id INTEGER REFERENCES suppliers(id),
  source_id INTEGER REFERENCES documents(id),
  party_name TEXT NOT NULL, party_address TEXT, ship_address TEXT, party_gstin TEXT,
  party_state TEXT, party_state_code TEXT, party_contact TEXT,
  ref_no TEXT, ref_date TEXT, due_date TEXT, payment_terms_days INTEGER, delivery_terms TEXT,
  dispatch_through TEXT, destination TEXT, eway_bill_no TEXT, subject TEXT,
  terms TEXT, notes TEXT, affects_stock INTEGER NOT NULL DEFAULT 0, inter_state INTEGER NOT NULL DEFAULT 0,
  subtotal REAL NOT NULL DEFAULT 0, tax_total REAL NOT NULL DEFAULT 0,
  round_off REAL NOT NULL DEFAULT 0, total REAL NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL DEFAULT (datetime('now','localtime')),
  closed INTEGER NOT NULL DEFAULT 0, -- order or PO marked completed
  returnable INTEGER NOT NULL DEFAULT 0, -- challan whose goods must come back
  mark_seal INTEGER, mark_signature INTEGER, -- print seal / signature; empty follows Settings
  UNIQUE (doc_type, doc_no, revision)
);
CREATE TABLE IF NOT EXISTS doc_lines (
  id INTEGER PRIMARY KEY,
  doc_id INTEGER NOT NULL REFERENCES documents(id) ON DELETE CASCADE,
  line_no INTEGER NOT NULL, part_id INTEGER REFERENCES parts(id),
  part_no TEXT, description TEXT NOT NULL, hsn TEXT, uom TEXT,
  qty REAL NOT NULL CHECK (qty > 0), rate REAL NOT NULL CHECK (rate >= 0),
  discount_pct REAL NOT NULL DEFAULT 0, tax_percent REAL NOT NULL DEFAULT 0,
  taxable REAL NOT NULL, tax_amount REAL NOT NULL, amount REAL NOT NULL,
  source_line_id INTEGER REFERENCES doc_lines(id), remarks TEXT
);
CREATE INDEX IF NOT EXISTS idx_lines_doc ON doc_lines(doc_id);
CREATE INDEX IF NOT EXISTS idx_lines_source ON doc_lines(source_line_id);

-- Stock written off from the Stock screen.
CREATE TABLE IF NOT EXISTS scrap (
  id INTEGER PRIMARY KEY, part_id INTEGER NOT NULL REFERENCES parts(id), scrap_date TEXT NOT NULL,
  qty REAL NOT NULL CHECK (qty > 0), unit_cost REAL NOT NULL DEFAULT 0, reason TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active','restored'))
);

-- Goods that came back against a returnable delivery challan.
CREATE TABLE IF NOT EXISTS challan_returns (
  id INTEGER PRIMARY KEY, doc_id INTEGER NOT NULL REFERENCES documents(id), line_id INTEGER NOT NULL,
  return_date TEXT NOT NULL, qty REAL NOT NULL CHECK (qty > 0), note TEXT,
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active','cancelled'))
);

-- Files kept with a part (photos, drawings) or an order / PO (customer PO, supplier quote).
CREATE TABLE IF NOT EXISTS attachments (
  id INTEGER PRIMARY KEY, part_id INTEGER REFERENCES parts(id) ON DELETE CASCADE,
  doc_id INTEGER REFERENCES documents(id) ON DELETE CASCADE, name TEXT NOT NULL, size INTEGER NOT NULL,
  data BLOB NOT NULL, created_at TEXT NOT NULL DEFAULT (datetime('now','localtime'))
);

-- Money received or paid ahead of a bill, and how it was later adjusted or refunded.
CREATE TABLE IF NOT EXISTS advances (
  id INTEGER PRIMARY KEY, adv_no TEXT NOT NULL UNIQUE, direction TEXT NOT NULL CHECK (direction IN ('IN','OUT')),
  customer_id INTEGER REFERENCES customers(id), supplier_id INTEGER REFERENCES suppliers(id), party_name TEXT NOT NULL,
  ref_doc_id INTEGER REFERENCES documents(id), adv_date TEXT NOT NULL, amount REAL NOT NULL CHECK (amount > 0),
  tds REAL NOT NULL DEFAULT 0, mode TEXT NOT NULL, txn_ref TEXT, remarks TEXT,
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active','cancelled'))
);
CREATE TABLE IF NOT EXISTS advance_uses (
  id INTEGER PRIMARY KEY, advance_id INTEGER NOT NULL REFERENCES advances(id),
  kind TEXT NOT NULL CHECK (kind IN ('adjust','refund')), doc_id INTEGER REFERENCES documents(id), use_date TEXT NOT NULL,
  amount REAL NOT NULL CHECK (amount > 0), mode TEXT, txn_ref TEXT,
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active','cancelled'))
);

-- Single stock location. On-hand = SUM(qty). Rows are only ever added, never edited.
CREATE TABLE IF NOT EXISTS stock_moves (
  id INTEGER PRIMARY KEY, part_id INTEGER NOT NULL REFERENCES parts(id),
  move_date TEXT NOT NULL, qty REAL NOT NULL, unit_cost REAL NOT NULL DEFAULT 0,
  reason TEXT NOT NULL, doc_id INTEGER REFERENCES documents(id), note TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now','localtime'))
);
CREATE INDEX IF NOT EXISTS idx_moves_part ON stock_moves(part_id);

CREATE TABLE IF NOT EXISTS payments (
  id INTEGER PRIMARY KEY, pay_no TEXT NOT NULL UNIQUE, direction TEXT NOT NULL CHECK (direction IN ('IN','OUT')),
  doc_id INTEGER NOT NULL REFERENCES documents(id), pay_date TEXT NOT NULL,
  amount REAL NOT NULL CHECK (amount >= 0), tds REAL NOT NULL DEFAULT 0, other_deduction REAL NOT NULL DEFAULT 0,
  mode TEXT NOT NULL, txn_ref TEXT, remarks TEXT,
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active','cancelled'))
);

CREATE TABLE IF NOT EXISTS ledger_groups (
  id INTEGER PRIMARY KEY, name TEXT NOT NULL UNIQUE,
  nature TEXT NOT NULL CHECK (nature IN ('Asset','Liability','Income','Expense'))
);
CREATE TABLE IF NOT EXISTS ledgers (
  id INTEGER PRIMARY KEY, name TEXT NOT NULL UNIQUE COLLATE NOCASE,
  group_id INTEGER NOT NULL REFERENCES ledger_groups(id),
  opening_balance REAL NOT NULL DEFAULT 0, opening_type TEXT NOT NULL DEFAULT 'Dr' CHECK (opening_type IN ('Dr','Cr')),
  system_key TEXT UNIQUE, customer_id INTEGER UNIQUE REFERENCES customers(id),
  supplier_id INTEGER UNIQUE REFERENCES suppliers(id)
);
CREATE TABLE IF NOT EXISTS vouchers (
  id INTEGER PRIMARY KEY, voucher_no TEXT NOT NULL, voucher_type TEXT NOT NULL, voucher_date TEXT NOT NULL,
  ref_no TEXT, narration TEXT, source_type TEXT NOT NULL, source_id INTEGER,
  UNIQUE (source_type, source_id)
);
CREATE TABLE IF NOT EXISTS voucher_entries (
  id INTEGER PRIMARY KEY, voucher_id INTEGER NOT NULL REFERENCES vouchers(id) ON DELETE CASCADE,
  ledger_id INTEGER NOT NULL REFERENCES ledgers(id), dr REAL NOT NULL DEFAULT 0, cr REAL NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS idx_entries_ledger ON voucher_entries(ledger_id);
`;

const SERIES = [
  ['ENQ', 'Enquiry', 'ENQ/{FY}/{SEQ}'],
  ['QUOTE', 'Quotation', 'QT/{FY}/{SEQ}'],
  ['ORDER', 'Sales Order', 'SO/{FY}/{SEQ}'],
  ['PO', 'Purchase Order', 'PO/{FY}/{SEQ}'],
  ['SPO', 'Service Purchase Order', 'SPO/{FY}/{SEQ}'],
  ['GR', 'Goods Receipt', 'GR/{FY}/{SEQ}'],
  ['INVOICE', 'Invoice', 'INV/{FY}/{SEQ}'],
  ['CN', 'Credit Note', 'CN/{FY}/{SEQ}'],
  ['DN', 'Debit Note (Customer)', 'DN/{FY}/{SEQ}'],
  ['SDN', 'Debit Note (Supplier)', 'SDN/{FY}/{SEQ}'],
  ['PAY_IN', 'Payment Receipt', 'RCP/{FY}/{SEQ}'],
  ['PAY_OUT', 'Payment Voucher', 'PV/{FY}/{SEQ}'],
  ['ADV_IN', 'Advance Receipt', 'ADR/{FY}/{SEQ}'],
  ['ADV_OUT', 'Advance Payment', 'ADP/{FY}/{SEQ}'],
  ['JOURNAL', 'Journal Voucher', 'JV/{FY}/{SEQ}'],
  ['DC', 'Delivery Challan', 'DC/{FY}/{SEQ}'],
  ['PI', 'Proforma Invoice', 'PI/{FY}/{SEQ}'],
];

const GROUPS = [
  ['Sundry Debtors', 'Asset'], ['Sundry Creditors', 'Liability'], ['Bank Accounts', 'Asset'],
  ['Cash-in-Hand', 'Asset'], ['Duties and Taxes', 'Liability'], ['Tax Receivable', 'Asset'],
  ['Sales Accounts', 'Income'], ['Purchase Accounts', 'Expense'], ['Direct Expenses', 'Expense'],
  ['Indirect Expenses', 'Expense'], ['Indirect Incomes', 'Income'], ['Capital Account', 'Liability'],
  ['Fixed Assets', 'Asset'], ['Loans', 'Liability'],
];

const SYSTEM_LEDGERS = [
  ['cash', 'Cash', 'Cash-in-Hand'], ['bank', 'Bank', 'Bank Accounts'],
  ['sales', 'Sales', 'Sales Accounts'], ['sales_return', 'Sales Returns', 'Sales Accounts'],
  ['purchase', 'Purchases', 'Purchase Accounts'], ['purchase_return', 'Purchase Returns', 'Purchase Accounts'],
  ['out_cgst', 'Output CGST', 'Duties and Taxes'], ['out_sgst', 'Output SGST', 'Duties and Taxes'],
  ['out_igst', 'Output IGST', 'Duties and Taxes'], ['in_cgst', 'Input CGST', 'Tax Receivable'],
  ['in_sgst', 'Input SGST', 'Tax Receivable'], ['in_igst', 'Input IGST', 'Tax Receivable'],
  ['tds_receivable', 'TDS Receivable', 'Tax Receivable'], ['tds_payable', 'TDS Payable', 'Duties and Taxes'],
  ['discount_allowed', 'Discount / Deductions Allowed', 'Indirect Expenses'],
  ['discount_received', 'Discount / Deductions Received', 'Indirect Incomes'],
  ['round_off', 'Round Off', 'Indirect Expenses'],
  ['charges_in', 'Extra Charges Recovered', 'Indirect Incomes'], ['charges_out', 'Extra Charges on Purchases', 'Direct Expenses'],
];

// Older databases only allowed the first set of document types. SQLite cannot change that rule
// in place, so the table is rebuilt once. A copy of the database is kept beside it first.
function upgradeDocuments(db, file) {
  const table = db.prepare("SELECT sql FROM sqlite_master WHERE type='table' AND name='documents'").get();
  if (!table.sql.includes('CHECK (doc_type IN')) return;
  if (file !== ':memory:') {
    const copy = `${file}.before-upgrade`;
    fs.rmSync(copy, { force: true });
    db.prepare('VACUUM INTO ?').run(copy);
  }
  const columns = db.prepare('PRAGMA table_info(documents)').all().map((c) => c.name).join(',');
  const create = SCHEMA.match(/CREATE TABLE IF NOT EXISTS documents \([\s\S]*?\n\);/)[0]
    .replace('IF NOT EXISTS documents', 'documents_new');
  db.exec('PRAGMA foreign_keys = OFF');
  try {
    tx(db, () => {
      db.exec(create);
      db.exec(`INSERT INTO documents_new (${columns}) SELECT ${columns} FROM documents`);
      db.exec('DROP TABLE documents');
      db.exec('ALTER TABLE documents_new RENAME TO documents');
      if (db.prepare('PRAGMA foreign_key_check').all().length) throw new Error('Database upgrade failed its checks');
    });
  } finally {
    db.exec('PRAGMA foreign_keys = ON');
  }
}

// Part images used to have their own table; they are ordinary attachments now.
function movePartImages(db) {
  const rows = db.prepare('SELECT * FROM part_images ORDER BY id').all();
  if (!rows.length) return;
  tx(db, () => {
    const insert = db.prepare('INSERT INTO attachments (part_id,name,size,data) VALUES (?,?,?,?)');
    rows.forEach((row, i) => {
      const [, type, base64] = /^data:image\/(\w+);base64,(.*)$/.exec(row.data) || [];
      if (!base64) return;
      const data = Buffer.from(base64, 'base64');
      insert.run(row.part_id, `image-${i + 1}.${type === 'jpeg' ? 'jpg' : type}`, data.length, data);
    });
    db.exec('DELETE FROM part_images');
  });
}

function addColumns(db, table, definitions) {
  const present = db.prepare(`PRAGMA table_info(${table})`).all().map((c) => c.name);
  definitions.filter((d) => !present.includes(d.split(' ')[0])).forEach((d) => db.exec(`ALTER TABLE ${table} ADD COLUMN ${d}`));
}

function openDatabase(file) {
  const db = new DatabaseSync(file);
  db.exec('PRAGMA foreign_keys = ON; PRAGMA journal_mode = WAL;');
  db.exec(SCHEMA);
  // Columns added after the first release; older databases and backups get them here.
  const present = db.prepare('PRAGMA table_info(documents)').all().map((c) => c.name);
  ['closed', 'returnable'].filter((c) => !present.includes(c))
    .forEach((c) => db.exec(`ALTER TABLE documents ADD COLUMN ${c} INTEGER NOT NULL DEFAULT 0`));
  upgradeDocuments(db, file);
  const columns = db.prepare('PRAGMA table_info(documents)').all().map((c) => c.name);
  ['mark_seal', 'mark_signature'].filter((c) => !columns.includes(c))
    .forEach((c) => db.exec(`ALTER TABLE documents ADD COLUMN ${c} INTEGER`));
  // Extra charges, separate taxes, quotation tables and price rows came later too.
  addColumns(db, 'documents', ['charges TEXT', 'charges_total REAL NOT NULL DEFAULT 0', 'other_tax_total REAL NOT NULL DEFAULT 0',
    'extra_tables TEXT', 'price_options INTEGER NOT NULL DEFAULT 0',
    'service INTEGER NOT NULL DEFAULT 0', 'payment_terms TEXT', 'referred_by TEXT', 'pre_tax_name TEXT', 'pre_tax_percent REAL NOT NULL DEFAULT 0', 'pre_tax_total REAL NOT NULL DEFAULT 0']);
  addColumns(db, 'doc_lines', ['tax2_name TEXT', 'tax2_percent REAL NOT NULL DEFAULT 0', 'tax2_amount REAL NOT NULL DEFAULT 0',
    'same_item INTEGER NOT NULL DEFAULT 0']);
  addColumns(db, 'payments', ['deductions TEXT']); // the tax lines that make up the TDS
  movePartImages(db);
  tx(db, () => {
    const series = db.prepare('INSERT OR IGNORE INTO number_series (doc_type,label,format) VALUES (?,?,?)');
    SERIES.forEach((s) => series.run(...s));
    const group = db.prepare('INSERT OR IGNORE INTO ledger_groups (name,nature) VALUES (?,?)');
    GROUPS.forEach((g) => group.run(...g));
    const ledger = db.prepare(`INSERT OR IGNORE INTO ledgers (system_key,name,group_id)
      VALUES (?,?,(SELECT id FROM ledger_groups WHERE name=?))`);
    SYSTEM_LEDGERS.forEach((l) => ledger.run(...l));
  });
  return db;
}

// Run fn inside a transaction; nested calls join the outer one.
function tx(db, fn) {
  if (db.isTransaction) return fn();
  db.exec('BEGIN IMMEDIATE');
  try {
    const out = fn();
    db.exec('COMMIT');
    return out;
  } catch (e) {
    db.exec('ROLLBACK');
    throw e;
  }
}

module.exports = { openDatabase, tx };
