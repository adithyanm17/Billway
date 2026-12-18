'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { createApi } = require('../src/services/api');
const { amountInWords } = require('../src/services/print');

const DATE = '2026-12-16';

function setup(options = {}) {
  const app = createApi(':memory:');
  const api = (name, args) => app.call(name, args);
  api('settings.saveCompany', { name: 'EDAC Test', state: 'Tamil Nadu', state_code: '33', gstin: '33abcde1234f1z5' });
  if (options.noRound) api('settings.saveOptions', { round_off: false, print_seal: true, print_signature: true });
  const customer = api('masters.save', { kind: 'customers', data: { name: 'Acme', state_code: '33', address: '1 Road' } });
  const outside = api('masters.save', { kind: 'customers', data: { name: 'Bangalore Co', state_code: '29' } });
  const supplier = api('masters.save', { kind: 'suppliers', data: { name: 'Steel Supply', state_code: '33' } });
  const part = api('masters.save', { kind: 'parts', data: { part_no: 'p-001', name: 'Bracket', uom: 'Nos', hsn: '7308', sale_rate: 100, purchase_rate: 60, tax_percent: 18 } });
  const service = api('masters.save', { kind: 'parts', data: { part_no: 'SRV', name: 'Labour', uom: 'Hr', track_stock: false } });
  const line = (qty, rate = 100, extra = {}) => ({ part_id: part, qty, rate, tax_percent: 18, ...extra });
  const save = (doc) => api('documents.save', { doc_date: DATE, ...doc });
  const doc = (id) => api('documents.get', { id });
  const stock = () => api('stock.list').find((s) => s.id === part).on_hand;
  const balance = (name) => api('ledger.list').find((l) => l.name === name).balance;
  const opening = (qty) => api('stock.adjust', { part_id: part, counted: qty, move_date: DATE, note: 'Opening stock', unit_cost: 60 });
  const books = () => { const t = api('ledger.trialBalance'); assert.equal(t.dr, t.cr, 'trial balance'); };
  return { api, app, customer, outside, supplier, part, service, line, save, doc, stock, balance, opening, books };
}

test('purchase order -> goods receipt puts stock straight in and posts the purchase', () => {
  const t = setup();
  const po = t.save({ doc_type: 'PO', supplier_id: t.supplier, lines: [t.line(10, 60)] });
  assert.equal(po.doc_no, 'PO/26-27/0001');
  assert.equal(t.stock(), 0);
  const draft = t.api('documents.draftFrom', { type: 'GR', sourceId: po.id });
  const gr = t.save({ ...draft, lines: [{ ...draft.lines[0], qty: 4 }] });
  assert.equal(t.stock(), 4);
  assert.equal(t.doc(po.id).progress, 'Pending');
  assert.equal(t.api('documents.draftFrom', { type: 'GR', sourceId: po.id }).lines[0].qty, 6);
  assert.equal(t.doc(gr.id).total, 283); // 240 + 43.20 rounded
  assert.equal(t.balance('Steel Supply'), -283);
  assert.equal(t.balance('Input CGST'), 21.6);
  assert.throws(() => t.api('documents.cancel', { id: po.id }), /already used/);
  t.books();
});

test('quote -> order -> invoice deducts stock only at invoice time', () => {
  const t = setup();
  t.opening(10);
  const quote = t.save({ doc_type: 'QUOTE', customer_id: t.customer, lines: [t.line(5)] });
  const order = t.save(t.api('documents.draftFrom', { type: 'ORDER', sourceId: quote.id }));
  assert.equal(t.stock(), 10);
  const inv = t.save(t.api('documents.draftFrom', { type: 'INVOICE', sourceId: order.id }));
  assert.equal(inv.doc_no, 'INV/26-27/0001');
  assert.equal(t.stock(), 5);
  assert.equal(t.doc(order.id).progress, 'Completed');
  assert.equal(t.doc(quote.id).progress, 'Ordered');
  assert.equal(t.balance('Acme'), 590);
  assert.equal(t.balance('Sales'), -500);
  assert.equal(t.balance('Output SGST'), -45);
  assert.throws(() => t.api('documents.draftFrom', { type: 'INVOICE', sourceId: order.id }), /Nothing is pending/);
  t.books();
});

test('invoice is refused when stock is short, and nothing is half saved', () => {
  const t = setup();
  t.opening(3);
  assert.throws(() => t.save({ doc_type: 'INVOICE', customer_id: t.customer, lines: [t.line(2), t.line(2)] }), /Not enough stock of P-001/);
  assert.equal(t.stock(), 3);
  assert.equal(t.api('documents.list', { type: 'INVOICE' }).length, 0);
  assert.equal(t.api('ledger.vouchers').length, 0);
  // The number was not used up by the failed attempt.
  assert.equal(t.save({ doc_type: 'INVOICE', customer_id: t.customer, lines: [t.line(3)] }).doc_no, 'INV/26-27/0001');
  // Services never touch stock.
  t.save({ doc_type: 'INVOICE', customer_id: t.customer, lines: [{ part_id: t.service, qty: 8, rate: 500 }] });
  assert.equal(t.stock(), 0);
});

test('editing and cancelling an invoice restores stock and accounts', () => {
  const t = setup();
  t.opening(10);
  const inv = t.save({ doc_type: 'INVOICE', customer_id: t.customer, lines: [t.line(4)] });
  t.save({ id: inv.id, doc_type: 'INVOICE', customer_id: t.customer, lines: [t.line(7)] });
  assert.equal(t.stock(), 3);
  assert.equal(t.balance('Acme'), 826);
  t.api('documents.cancel', { id: inv.id });
  assert.equal(t.stock(), 10);
  assert.equal(t.balance('Acme'), 0);
  assert.throws(() => t.api('documents.cancel', { id: inv.id }), /cancelled/);
  const moves = t.api('stock.moves', { part_id: t.part });
  assert.equal(moves[0].balance, 10);
  assert.ok(moves.length >= 4, 'history keeps every movement');
});

test('a goods receipt cannot be cancelled after its stock was sold', () => {
  const t = setup();
  const gr = t.save({ doc_type: 'GR', supplier_id: t.supplier, lines: [t.line(5, 60)] });
  t.save({ doc_type: 'INVOICE', customer_id: t.customer, lines: [t.line(4)] });
  assert.throws(() => t.api('documents.cancel', { id: gr.id }), /Not enough stock/);
  assert.equal(t.stock(), 1);
  assert.equal(t.doc(gr.id).status, 'active');
});

test('inter-state invoice charges IGST', () => {
  const t = setup();
  t.opening(5);
  const inv = t.save({ doc_type: 'INVOICE', customer_id: t.outside, lines: [t.line(1)] });
  assert.equal(t.doc(inv.id).inter_state, 1);
  assert.equal(t.balance('Output IGST'), -18);
  assert.equal(t.balance('Output CGST'), 0);
  t.books();
});

test('payments with TDS, over-payment guard, cancel', () => {
  const t = setup();
  t.opening(10);
  const inv = t.save({ doc_type: 'INVOICE', customer_id: t.customer, lines: [t.line(10)] }); // 1180
  const pay = (extra) => t.api('payments.save', { doc_id: inv.id, direction: 'IN', pay_date: DATE, mode: 'UPI', ...extra });
  assert.throws(() => pay({ amount: 1200 }), /Only 1180.00 is due/);
  const first = pay({ amount: 500, tds: 20 });
  assert.equal(first.pay_no, 'RCP/26-27/0001');
  assert.equal(t.doc(inv.id).balance, 660);
  assert.equal(t.doc(inv.id).progress, 'Part paid');
  assert.throws(() => t.api('documents.cancel', { id: inv.id }), /Cancel the payment first/);
  pay({ amount: 660 });
  assert.equal(t.doc(inv.id).progress, 'Paid');
  assert.equal(t.balance('Acme'), 0);
  assert.equal(t.balance('Bank'), 1160);
  assert.equal(t.balance('TDS Receivable'), 20);
  t.api('payments.cancel', { id: first.id });
  assert.equal(t.doc(inv.id).balance, 520);
  assert.equal(t.balance('Acme'), 520);
  t.books();
});

test('supplier payment posts against the bank', () => {
  const t = setup();
  const gr = t.save({ doc_type: 'GR', supplier_id: t.supplier, lines: [t.line(10, 100)] });
  t.api('payments.save', { doc_id: gr.id, direction: 'OUT', pay_date: DATE, mode: 'Cash', amount: 1180 });
  assert.equal(t.balance('Steel Supply'), 0);
  assert.equal(t.balance('Cash'), -1180);
  t.books();
});

test('credit note with goods returned, refund, and note limits', () => {
  const t = setup();
  t.opening(10);
  const inv = t.save({ doc_type: 'INVOICE', customer_id: t.customer, lines: [t.line(5)] }); // 590
  t.api('payments.save', { doc_id: inv.id, direction: 'IN', pay_date: DATE, mode: 'UPI', amount: 590 });
  const draft = t.api('documents.draftFrom', { type: 'CN', sourceId: inv.id });
  t.save({ ...draft, affects_stock: true, lines: [{ ...draft.lines[0], qty: 2 }] });
  assert.equal(t.stock(), 7);
  assert.equal(t.doc(inv.id).balance, -236);
  assert.equal(t.doc(inv.id).progress, 'Refund due');
  assert.throws(() => t.save({ ...draft, affects_stock: true, lines: [{ ...draft.lines[0], qty: 4 }] }), /more than the 3 pending/);
  assert.throws(() => t.save({ ...draft, lines: [{ ...draft.lines[0], qty: 5 }] }), /cannot exceed/);
  t.api('payments.save', { doc_id: inv.id, direction: 'OUT', pay_date: DATE, mode: 'UPI', amount: 236 });
  assert.equal(t.doc(inv.id).balance, 0);
  assert.equal(t.balance('Acme'), 0);
  t.books();
});

test('debit notes: customer adds to the invoice, supplier return removes stock', () => {
  const t = setup();
  const gr = t.save({ doc_type: 'GR', supplier_id: t.supplier, lines: [t.line(10, 100)] });
  const sdn = t.api('documents.draftFrom', { type: 'SDN', sourceId: gr.id });
  t.save({ ...sdn, doc_date: DATE, affects_stock: true, lines: [{ ...sdn.lines[0], qty: 3 }] });
  assert.equal(t.stock(), 7);
  assert.equal(t.doc(gr.id).balance, 826);
  assert.equal(t.balance('Steel Supply'), -826);

  const inv = t.save({ doc_type: 'INVOICE', customer_id: t.customer, lines: [t.line(1)] });
  const dn = t.api('documents.draftFrom', { type: 'DN', sourceId: inv.id });
  t.save({ ...dn, doc_date: DATE, lines: [{ ...dn.lines[0], rate: 10 }] });
  assert.equal(t.doc(inv.id).balance, 130);
  assert.equal(t.stock(), 6);
  t.books();
});

test('quote revisions keep the earlier version', () => {
  const t = setup();
  const quote = t.save({ doc_type: 'QUOTE', party_name: 'New Prospect', lines: [t.line(1)] });
  const next = t.save({ id: quote.id, revise: true, doc_type: 'QUOTE', party_name: 'New Prospect', lines: [t.line(2)] });
  assert.equal(next.doc_no, quote.doc_no);
  assert.equal(t.doc(next.id).revision, 1);
  assert.equal(t.doc(quote.id).status, 'revised');
  assert.equal(t.doc(quote.id).lines[0].qty, 1);
  // A prospect quote becomes an order once a customer is chosen.
  const draft = t.api('documents.draftFrom', { type: 'ORDER', sourceId: next.id });
  assert.throws(() => t.save(draft), /Choose a customer/);
  t.save({ ...draft, customer_id: t.customer });
});

test('numbering: custom format, next number, financial year restart', () => {
  const t = setup();
  const rows = t.api('numbering.list');
  const quote = rows.find((r) => r.doc_type === 'QUOTE');
  t.api('numbering.save', { rows: [{ ...quote, format: 'EDAC/Q/{FY}/{SEQ}', padding: 3, next_no: 41 }] });
  const save = (doc_date) => t.save({ doc_type: 'QUOTE', doc_date, customer_id: t.customer, lines: [t.line(1)] }).doc_no;
  assert.equal(save(DATE), 'EDAC/Q/26-27/041');
  assert.equal(save(DATE), 'EDAC/Q/26-27/042');
  assert.equal(save('2027-04-01'), 'EDAC/Q/27-28/001');
  assert.throws(() => t.api('numbering.save', { rows: [{ ...quote, format: 'Q-{SEQ}', yearly: 1 }] }), /add \{FY\}/);
  assert.throws(() => t.save({ doc_type: 'QUOTE', doc_no: 'EDAC/Q/26-27/041', customer_id: t.customer, lines: [t.line(1)] }), /already used/);
});

test('renaming a customer keeps one ledger; used masters cannot be deleted', () => {
  const t = setup();
  t.opening(2);
  t.save({ doc_type: 'INVOICE', customer_id: t.customer, lines: [t.line(1)] });
  t.api('masters.save', { kind: 'customers', data: { id: t.customer, name: 'Acme Industries', state_code: '33' } });
  t.save({ doc_type: 'INVOICE', customer_id: t.customer, lines: [t.line(1)] });
  assert.equal(t.balance('Acme Industries'), 236);
  assert.throws(() => t.api('masters.delete', { kind: 'customers', id: t.customer }), /used in documents/);
  assert.throws(() => t.api('masters.delete', { kind: 'parts', id: t.part }), /used in documents/);
  assert.throws(() => t.api('masters.save', { kind: 'parts', data: { part_no: 'P-001', name: 'Copy', uom: 'Nos' } }), /already exists/);
});

test('manual journal must balance', () => {
  const t = setup();
  const [cash, bank] = ['Cash', 'Bank'].map((n) => t.api('ledger.list').find((l) => l.name === n).id);
  assert.throws(() => t.api('ledger.journal', { voucher_date: DATE, entries: [{ ledger_id: cash, dr: 10 }, { ledger_id: bank, cr: 9 }] }), /does not balance/);
  t.api('ledger.journal', { voucher_date: DATE, entries: [{ ledger_id: cash, dr: 10 }, { ledger_id: bank, cr: 10 }] });
  assert.equal(t.balance('Cash'), 10);
});

test('printing: company, terms, seal and signature, escaping', () => {
  const t = setup();
  const png = 'data:image/png;base64,iVBORw0KGgo=';
  t.api('settings.saveImage', { key: 'seal', dataUrl: png });
  t.api('settings.saveImage', { key: 'signature', dataUrl: png });
  assert.throws(() => t.api('settings.saveImage', { key: 'logo', dataUrl: 'data:text/html;base64,AAAA' }), /PNG or JPG/);
  const quote = t.save({ doc_type: 'QUOTE', party_name: '<script>x</script>', terms: '50% advance', lines: [t.line(1)] });
  const { html } = t.api('print.build', { kind: 'doc', id: quote.id });
  assert.match(html, /EDAC Test/);
  assert.match(html, /33ABCDE1234F1Z5/);
  assert.match(html, /50% advance/);
  assert.match(html, /alt="seal"/);
  assert.match(html, /alt="signature"/);
  assert.ok(!html.includes('<script>x'));
  t.api('settings.saveOptions', { print_seal: false, print_signature: true, round_off: true });
  assert.doesNotMatch(t.api('print.build', { kind: 'doc', id: quote.id }).html, /alt="seal"/);
});

test('amount in words uses the Indian system', () => {
  assert.equal(amountInWords(0), 'Rupees Zero Only');
  assert.equal(amountInWords(12345678.5), 'Rupees One Crore Twenty Three Lakh Forty Five Thousand Six Hundred Seventy Eight and Fifty Paise Only');
});

test('login: locked app refuses everything until the password or the answer is right', () => {
  const file = require('node:path').join(require('node:fs').mkdtempSync(require('node:path').join(require('node:os').tmpdir(), 'edac-auth-')), 'a.db');
  let app = createApi(file);
  const call = (name, args) => app.call(name, args);
  const login = { username: 'admin', password: 'secret1', confirm: 'secret1', question: 'First school?', answer: 'Green  Park', windows_unlock: true };
  assert.throws(() => call('auth.save', { ...login, confirm: 'other' }), /do not match/);
  assert.throws(() => call('auth.save', { ...login, password: 'ab', confirm: 'ab' }), /at least 4/);
  call('auth.save', login);
  assert.equal(call('auth.status').unlocked, true);
  const stored = app.db.prepare("SELECT value FROM settings WHERE key='auth'").get().value;
  assert.ok(!stored.includes('secret1') && !/green park/i.test(stored), 'only hashes are stored');
  app.close();

  app = createApi(file); // restart: locked again
  assert.equal(call('auth.status').unlocked, false);
  assert.equal(call('auth.status').username, '');
  assert.throws(() => call('dashboard'), /locked/);
  assert.throws(() => call('settings.get'), /locked/);
  assert.throws(() => call('auth.save', login), /Unlock/);
  assert.throws(() => call('auth.login', { username: 'admin', password: 'nope' }), /Wrong username/);
  call('auth.login', { username: 'ADMIN', password: 'secret1' });
  assert.equal(typeof call('dashboard').receivable.total, 'number');

  call('auth.lock');
  assert.throws(() => call('auth.resetWithAnswer', { answer: 'wrong', password: 'newpass', confirm: 'newpass' }), /not correct/);
  call('auth.resetWithAnswer', { answer: ' green park ', password: 'newpass', confirm: 'newpass' });
  call('auth.lock');
  assert.throws(() => call('auth.login', { username: 'admin', password: 'secret1' }), /Wrong/);
  call('auth.login', { username: 'admin', password: 'newpass' });

  assert.throws(() => call('auth.disable', { current_password: 'x' }), /wrong/);
  call('auth.disable', { current_password: 'newpass' });
  call('auth.lock');
  assert.equal(call('auth.status').unlocked, true, 'nothing to lock without a password');
  app.close();
});

test('login: repeated wrong passwords are slowed down', () => {
  let clock = 0;
  const app = createApi(':memory:');
  const auth = require('../src/services/auth')(app.db, () => clock).methods;
  auth['auth.save']({ username: 'u', password: 'pass1', confirm: 'pass1', question: 'q', answer: 'a' });
  auth['auth.lock']();
  for (let i = 0; i < 5; i += 1) assert.throws(() => auth['auth.login']({ username: 'u', password: 'x' }), /Wrong/);
  assert.throws(() => auth['auth.login']({ username: 'u', password: 'pass1' }), /Too many/);
  clock = 31000;
  assert.equal(auth['auth.login']({ username: 'u', password: 'pass1' }).unlocked, true);
});

test('reports: profit, balance sheet, registers and ageing agree', () => {
  const t = setup({ noRound: true });
  t.opening(10); // 10 x 60, not a profit
  t.save({ doc_type: 'GR', supplier_id: t.supplier, lines: [t.line(10, 60)] });
  t.save({ doc_type: 'INVOICE', customer_id: t.customer, lines: [t.line(5)] });
  const run = (key) => t.api('reports.run', { key, from: '2026-04-01', to: DATE });
  const cells = (r) => r.rows.map((row) => (Array.isArray(row) ? row : row.cells));
  const value = (r, label, i = 1) => cells(r).find((c) => c.includes(label))[i];

  const pl = run('profit-loss');
  assert.equal(value(pl, 'Net Sales'), 500);
  assert.equal(value(pl, 'Cost of Goods Sold') === '' ? cells(pl).filter((c) => c[0] === 'Cost of Goods Sold')[1][1] : 0, 300);
  assert.equal(value(pl, 'Net Profit'), 200);

  const bs = run('balance-sheet');
  assert.equal(value(bs, 'Total Liabilities', 2), value(bs, 'Total Assets', 2));
  assert.equal(value(bs, 'Profit and Loss to date', 2), 200);

  assert.equal(value(run('sales-register'), 'Total', 10), 590);
  assert.equal(value(run('purchase-register'), 'Total', 10), 708);
  assert.equal(value(run('gst-summary'), 'Net (output less input)', 5), -18);
  assert.equal(value(run('receivables'), 'Acme', 6), 590);
  assert.equal(value(run('payables'), 'Steel Supply', 6), 708);
  assert.deepEqual(cells(run('stock-summary'))[0].slice(3, 7), [0, 20, 5, 15]);
  const tb = cells(run('trial-balance')).at(-1);
  assert.equal(tb[2], tb[3]);

  // Every report runs, prints, and can be turned into a workbook.
  const { workbook } = require('../src/services/xlsx');
  t.api('reports.list').forEach(({ key }) => {
    const r = run(key);
    r.rows.forEach((row) => assert.equal((Array.isArray(row) ? row : row.cells).length, r.columns.length, key));
    assert.match(t.api('print.build', { kind: 'report', key, from: '2026-04-01', to: DATE }).html, /EDAC Test/);
    assert.equal(workbook([{ name: r.title, columns: r.columns.map((c) => c.label), rows: r.rows }]).subarray(0, 2).toString(), 'PK');
  });
  assert.throws(() => t.api('reports.run', { key: 'profit-loss', from: DATE, to: '2026-01-01' }), /after/);
});

test('data from the old app name is carried over once', () => {
  const fs = require('node:fs');
  const path = require('node:path');
  const root = fs.mkdtempSync(path.join(require('node:os').tmpdir(), 'billway-move-'));
  const [oldDir, newDir] = [path.join(root, 'old'), path.join(root, 'new')];
  fs.mkdirSync(oldDir);
  const old = createApi(path.join(oldDir, 'billing.db'));
  old.call('masters.save', { kind: 'customers', data: { name: 'Kept' } });
  const { migrateData } = require('../src/services/migrate');
  assert.equal(migrateData(oldDir, newDir), true); // while the old database is still open
  old.close();
  const moved = createApi(path.join(newDir, 'billing.db'));
  assert.equal(moved.call('masters.list', { kind: 'customers' })[0].name, 'Kept');
  moved.close();
  assert.equal(migrateData(oldDir, newDir), false, 'never overwrites newer data');
});

test('attachments: five per record, allowed types only, and they leave with the part', () => {
  const t = setup();
  const data = Buffer.from('hello').toString('base64');
  const add = (owner, name, body = data) => t.api('attachments.add', { ...owner, name, data: body });
  const part = { part_id: t.part };
  assert.throws(() => add(part, 'virus.exe'), /Only images/);
  assert.throws(() => add(part, 'big.pdf', Buffer.alloc(10 * 1024 * 1024 + 1).toString('base64')), /10 MB/);
  ['a.png', 'b.pdf', 'c.docx', 'd.xlsx', '..\\..\\e.csv'].forEach((name) => add(part, name));
  assert.throws(() => add(part, 'f.png'), /No more than 5/);
  const files = t.api('attachments.list', part);
  assert.deepEqual(files.map((f) => f.view), ['html', 'pdf', 'html', 'html', 'html']);
  assert.ok(!files[4].name.includes('\\'));
  assert.equal(t.api('attachments.file', { id: files[1].id }).data.toString(), 'hello');

  const po = t.save({ doc_type: 'PO', supplier_id: t.supplier, lines: [t.line(1)] });
  add({ doc_id: po.id }, 'quote.pdf');
  const quote = t.save({ doc_type: 'QUOTE', customer_id: t.customer, lines: [t.line(1)] });
  assert.throws(() => add({ doc_id: quote.id }, 'x.pdf'), /sales orders and purchase orders/);
  t.api('masters.delete', { kind: 'parts', id: t.api('masters.save', { kind: 'parts', data: { part_no: 'TMP', name: 'T', uom: 'Nos' } }) });
});

test('Word, Excel and CSV files are turned into escaped, printable pages', () => {
  const t = setup();
  const { zip } = require('../src/services/zip');
  const { workbook } = require('../src/services/xlsx');
  const view = (name, buffer) => {
    t.api('attachments.add', { part_id: t.part, name, data: buffer.toString('base64') });
    const file = t.api('attachments.list', { part_id: t.part }).find((f) => f.name === name);
    return t.api('print.build', { kind: 'attachment', id: file.id }).html;
  };
  const word = zip([['word/document.xml', `<?xml version="1.0"?><w:document xmlns:w="x"><w:body><w:p><w:r><w:rPr><w:b/></w:rPr><w:t>Quote &lt;script&gt;</w:t></w:r></w:p>
    <w:tbl><w:tr><w:tc><w:p><w:r><w:t>Cell</w:t></w:r></w:p></w:tc></w:tr></w:tbl></w:body></w:document>`]]);
  const html = view('q.docx', word);
  assert.match(html, /<b>Quote &lt;script&gt;<\/b>/);
  assert.match(html, /<td colspan="1"><p>Cell<\/p><\/td>/);
  const excel = view('s.xlsx', workbook([{ name: 'Prices', columns: ['Item', 'Rate'], rows: [['Bracket', 12.5]] }]));
  assert.match(excel, /<h3>Prices<\/h3>/);
  assert.match(excel, /<td>Bracket<\/td><td>12.5<\/td>/);
  assert.match(view('r.csv', Buffer.from('a,"b,c"\n1,<i>\n')), /<td>b,c<\/td>[\s\S]*<td>&lt;i&gt;<\/td>/);
  assert.throws(() => view('broken.docx', Buffer.from('nope')), /could not be read/);
});

test('zip backup round trip, and bad files are refused', () => {
  const fs = require('node:fs');
  const path = require('node:path');
  const dir = fs.mkdtempSync(path.join(require('node:os').tmpdir(), 'billway-backup-'));
  const { exportBackup, extractBackup } = require('../src/services/backup');
  const app = createApi(path.join(dir, 'live.db'));
  assert.equal(app.call('setup.status').needed, true);
  app.call('masters.save', { kind: 'customers', data: { name: 'In backup' } });
  assert.equal(app.call('setup.status').needed, false, 'existing data is not sent through setup');
  const file = path.join(dir, 'b.zip');
  fs.writeFileSync(file, exportBackup(app.db, dir));
  app.close();
  const restored = path.join(dir, 'restored.db');
  extractBackup(file, restored);
  const again = createApi(restored);
  assert.equal(again.call('masters.list', { kind: 'customers' })[0].name, 'In backup');
  again.close();
  const bad = path.join(dir, 'bad.zip');
  fs.writeFileSync(bad, 'PK this is not a backup, just some text that is long enough');
  assert.throws(() => extractBackup(bad, path.join(dir, 'x.db')), /not a BillWay backup/);
  fs.writeFileSync(bad, 'hello');
  assert.throws(() => extractBackup(bad, path.join(dir, 'x.db')), /not a BillWay backup/);
  assert.equal(fs.existsSync(path.join(dir, 'x.db')), false);
});

test('one receipt for several POs: completion, excess, items without a PO', () => {
  const t = setup();
  const po = (qty) => t.save({ doc_type: 'PO', supplier_id: t.supplier, lines: [t.line(qty, 60)] });
  const [a, b] = [po(10), po(5)];
  const pending = () => t.api('documents.pendingPOs', { supplier_id: t.supplier });
  const lines = pending().flatMap((p) => p.lines);
  assert.deepEqual(lines.map((l) => l.qty), [10, 5]);
  const receive = (rows) => t.save({ doc_type: 'GR', supplier_id: t.supplier, lines: rows });
  const first = receive([{ ...lines[0], qty: 10 }, { ...lines[1], qty: 2 }, t.line(1, 60)]);
  assert.deepEqual(first.excess, []);
  assert.equal(t.stock(), 13);
  assert.equal(t.doc(a.id).progress, 'Completed');
  assert.equal(t.doc(b.id).progress, 'Pending');
  assert.equal(t.doc(first.id).source_no, `${a.doc_no}, ${b.doc_no}`);
  assert.throws(() => t.api('documents.cancel', { id: b.id }), /already used/);

  const second = receive([{ ...pending()[0].lines[0], qty: 8 }]); // 3 pending, 8 received
  assert.equal(second.excess[0].qty, 5);
  assert.equal(t.stock(), 21);
  assert.equal(t.doc(b.id).progress, 'Completed');
  assert.equal(pending().length, 0);

  const report = t.api('reports.run', { key: 'excess-material', from: '2026-04-01', to: DATE });
  assert.deepEqual(report.rows.slice(0, -1).map((r) => [r[1], r[8], r[11]]),
    [[first.doc_no, 1, 'Not on the PO'], [second.doc_no, 5, 'More than ordered']]);

  // A receipt without any PO is a normal entry.
  receive([t.line(4, 60)]);
  assert.equal(t.api('reports.run', { key: 'excess-material', from: '2026-04-01', to: DATE }).rows.length, 3);
  const other = t.api('masters.save', { kind: 'suppliers', data: { name: 'Other' } });
  const c = po(1);
  assert.throws(() => t.save({ doc_type: 'GR', supplier_id: other, lines: t.api('documents.pendingPOs', {}).find((p) => p.id === c.id).lines }), /another supplier/);
});

test('orders and POs can be marked completed, reopened, cancelled and reported by status', () => {
  const t = setup();
  t.opening(20);
  const make = (doc_type, party) => t.save({ doc_type, ...party, lines: [t.line(5)] });
  const po = make('PO', { supplier_id: t.supplier });
  const dropped = make('PO', { supplier_id: t.supplier });
  make('PO', { supplier_id: t.supplier });
  t.api('documents.close', { id: po.id, closed: true });
  t.api('documents.cancel', { id: dropped.id });
  assert.equal(t.doc(po.id).progress, 'Completed');
  assert.throws(() => t.api('documents.draftFrom', { type: 'GR', sourceId: po.id }), /marked completed/);
  assert.equal(t.api('documents.pendingPOs', {}).length, 1);
  const rows = (key, status) => t.api('reports.run', { key, status }).rows.slice(0, -1);
  assert.equal(rows('po-status', 'Pending').length, 1);
  assert.equal(rows('po-status', 'Completed').length, 1);
  assert.equal(rows('po-status', 'Cancelled').length, 1);
  assert.equal(rows('po-status', '').length, 3);
  t.api('documents.close', { id: po.id, closed: false });
  assert.equal(t.doc(po.id).progress, 'Pending');

  const order = make('ORDER', { customer_id: t.customer });
  t.api('documents.close', { id: order.id, closed: true });
  assert.throws(() => t.api('documents.draftFrom', { type: 'INVOICE', sourceId: order.id }), /marked completed/);
  assert.equal(rows('order-status', 'Completed').length, 1);
});

test('documents carry a Code 128 barcode of their number', () => {
  const { encode, PATTERNS } = require('../src/services/barcode');
  assert.equal(PATTERNS.length, 107);
  assert.equal(new Set(PATTERNS).size, 107);
  PATTERNS.slice(0, 106).forEach((p, i) => {
    const w = [...p].map(Number);
    assert.equal(w.reduce((s, x) => s + x), 11, `pattern ${i} is 11 modules`);
    assert.equal((w[0] + w[2] + w[4]) % 2, 0, `pattern ${i} has an even bar width`);
  });
  // Start B, "A" (33), "B" (34), check (104 + 33 + 68) % 103 = 102, stop.
  assert.deepEqual(encode('AB'), [104, 33, 34, 102, 106]);
  const t = setup();
  const quote = t.save({ doc_type: 'QUOTE', customer_id: t.customer, lines: [t.line(1)] });
  const { html } = t.api('print.build', { kind: 'doc', id: quote.id });
  assert.match(html, new RegExp(`class="code"><svg[\\s\\S]+</svg>${quote.doc_no}</div>`));
});

test('delivery challan takes stock once, and the invoice from it does not take it again', () => {
  const t = setup();
  t.opening(20);
  const order = t.save({ doc_type: 'ORDER', customer_id: t.customer, lines: [t.line(8)] });
  const draft = (type, sourceId) => t.api('documents.draftFrom', { type, sourceId });
  const dc = t.save({ ...draft('DC', order.id), lines: [{ ...draft('DC', order.id).lines[0], qty: 5 }] });
  assert.match(dc.doc_no, /^DC\//);
  assert.equal(t.stock(), 15);
  assert.equal(t.doc(dc.id).progress, 'Not invoiced');
  assert.equal(draft('INVOICE', order.id).lines[0].qty, 3, 'delivered quantity is invoiced from the challan');

  const invoice = t.save(draft('INVOICE', dc.id));
  assert.equal(t.stock(), 15);
  assert.equal(t.doc(dc.id).progress, 'Invoiced');
  assert.throws(() => t.api('documents.cancel', { id: dc.id }), /already used/);
  t.save(draft('INVOICE', order.id));
  assert.equal(t.stock(), 12);
  assert.equal(t.doc(order.id).progress, 'Completed');

  t.api('documents.cancel', { id: invoice.id });
  t.api('documents.cancel', { id: dc.id });
  assert.equal(t.stock(), 17);
  assert.throws(() => t.save({ doc_type: 'DC', customer_id: t.customer, lines: [t.line(100)] }), /Not enough stock/);
});

test('supplier challans and customer receipts move stock without touching accounts', () => {
  const t = setup();
  t.opening(10);
  const vouchers = () => t.app.db.prepare('SELECT COUNT(*) AS n FROM vouchers').get().n;
  const before = vouchers();
  const out = t.save({ doc_type: 'SDC', supplier_id: t.supplier, lines: [t.line(4)] });
  assert.match(out.doc_no, /^DC\//);
  assert.equal(t.stock(), 6);
  const back = t.save({ doc_type: 'CGR', customer_id: t.customer, lines: [t.line(3)] });
  assert.match(back.doc_no, /^GR\//);
  assert.equal(t.stock(), 9);
  assert.equal(vouchers(), before);
  t.api('documents.cancel', { id: back.id });
  assert.equal(t.stock(), 6);
  assert.match(t.api('print.build', { kind: 'doc', id: out.id }).html, /DELIVERY CHALLAN/);
});

test('scrap needs a reason, cannot exceed stock and can be returned', () => {
  const t = setup();
  t.opening(10);
  const scrap = (qty, reason) => t.api('stock.scrap', { part_id: t.part, qty, reason, scrap_date: DATE });
  assert.throws(() => scrap(2, ''), /reason/);
  assert.throws(() => scrap(11, 'x'), /in stock/);
  scrap(4, 'Rusted');
  assert.equal(t.stock(), 6);
  const [row] = t.api('stock.scrapList');
  assert.equal(row.reason, 'Rusted');
  assert.equal(t.api('reports.run', { key: 'scrap-register', from: '2026-04-01', to: DATE }).rows.length, 2);
  t.api('stock.unscrap', { id: row.id });
  assert.equal(t.stock(), 10);
  assert.throws(() => t.api('stock.unscrap', { id: row.id }), /already/);
});

test('older part images become attachments', () => {
  const fs = require('node:fs');
  const path = require('node:path');
  const file = path.join(fs.mkdtempSync(path.join(require('node:os').tmpdir(), 'billway-img-')), 'a.db');
  const app = createApi(file);
  const id = app.call('masters.save', { kind: 'parts', data: { part_no: 'A', name: 'A', uom: 'Nos' } });
  app.db.prepare('INSERT INTO part_images (part_id,data) VALUES (?,?)').run(id, 'data:image/jpeg;base64,/9j/4AAQ');
  app.close();
  const again = createApi(file);
  assert.deepEqual(again.call('attachments.list', { part_id: id }).map((f) => f.name), ['image-1.jpg']);
  again.close();
});

test('returnable challan: goods come back in parts, keep their value, and are never invoiced', () => {
  const t = setup();
  t.opening(10);
  const value = () => t.api('reports.run', { key: 'balance-sheet', to: DATE }).rows.find((r) => (r.cells || r).includes('Closing stock'));
  const before = JSON.stringify(value());
  const dc = t.save({ doc_type: 'SDC', supplier_id: t.supplier, returnable: true, due_date: DATE, lines: [t.line(6)] });
  assert.equal(t.stock(), 4);
  assert.equal(JSON.stringify(value()), before, 'goods at the job worker are still ours');
  assert.equal(t.api('stock.list').find((s) => s.id === t.part).out_qty, 6);
  assert.equal(t.doc(dc.id).progress, 'Pending return');
  assert.throws(() => t.api('documents.draftFrom', { type: 'INVOICE', sourceId: dc.id }), /./);
  const line = t.doc(dc.id).lines[0].id;
  const back = (qty) => t.api('documents.returnGoods', { id: dc.id, return_date: DATE, lines: [{ line_id: line, qty }] });
  back(2);
  assert.equal(t.stock(), 6);
  assert.throws(() => back(5), /still out/);
  assert.throws(() => t.api('documents.cancel', { id: dc.id }), /returned/);
  back(4);
  assert.equal(t.doc(dc.id).progress, 'Returned');
  assert.equal(t.api('reports.run', { key: 'job-work', status: 'Completed' }).rows.length, 1);
  t.doc(dc.id).returns.forEach((r) => t.api('documents.undoReturn', { id: r.id }));
  assert.equal(t.stock(), 4);
  t.api('documents.cancel', { id: dc.id });
  assert.equal(t.stock(), 10);
});

test('one invoice for several orders; an order completes only when fully invoiced', () => {
  const t = setup();
  t.opening(50);
  const order = (qty) => t.save({ doc_type: 'ORDER', customer_id: t.customer, lines: [t.line(qty)] });
  const [a, b] = [order(5), order(8)];
  const pending = () => t.api('documents.pendingOrders', { customer_id: t.customer });
  const lines = pending().flatMap((o) => o.lines);
  assert.deepEqual(lines.map((l) => l.qty), [5, 8]);
  const invoice = (rows, extra) => t.save({ doc_type: 'INVOICE', customer_id: t.customer, lines: rows, ...extra });
  assert.throws(() => invoice([{ ...lines[0], qty: 6 }]), /more than the 5 pending/);
  assert.throws(() => t.save({ doc_type: 'INVOICE', customer_id: t.outside, lines }), /another customer/);
  const first = invoice([lines[0], { ...lines[1], qty: 3 }]);
  assert.equal(t.stock(), 42);
  assert.equal(t.doc(a.id).progress, 'Completed');
  assert.equal(t.doc(b.id).progress, 'Pending');
  assert.equal(t.doc(first.id).source_no, `${a.doc_no}, ${b.doc_no}`);
  invoice(pending()[0].lines);
  assert.equal(t.doc(b.id).progress, 'Completed');
  assert.equal(pending().length, 0);

  // Delivered on a challan but not billed yet: still pending, and offered through the challan.
  const c = order(4);
  const dc = t.save(t.api('documents.draftFrom', { type: 'DC', sourceId: c.id }));
  assert.equal(t.doc(c.id).progress, 'Pending');
  assert.deepEqual(pending().map((p) => p.doc_no), [dc.doc_no]);
  invoice(pending()[0].lines);
  assert.equal(t.doc(c.id).progress, 'Completed');
});

test('proforma invoice touches nothing and never locks its quote or order', () => {
  const t = setup();
  t.opening(5);
  const quote = t.save({ doc_type: 'QUOTE', customer_id: t.customer, lines: [t.line(2)] });
  const pi = t.save(t.api('documents.draftFrom', { type: 'PI', sourceId: quote.id }));
  assert.match(pi.doc_no, /^PI\//);
  assert.equal(t.stock(), 5);
  assert.equal(t.doc(quote.id).progress, 'Open');
  assert.equal(t.api('ledger.list').find((l) => l.name === 'Acme')?.balance || 0, 0);
  assert.match(t.api('print.build', { kind: 'doc', id: pi.id }).html, /PROFORMA INVOICE/);
  t.save(t.api('documents.draftFrom', { type: 'INVOICE', sourceId: pi.id }));
  assert.equal(t.stock(), 3);
});

test('dashboard: owed totals ignore the period, sales and purchases follow it', () => {
  const t = setup();
  const now = require('../src/services/util').today();
  const { periodRange, monthsBetween } = require('../src/services/dashboard');
  assert.deepEqual(periodRange('last-month', '2026-01-15'), { from: '2025-12-01', to: '2025-12-31' });
  assert.deepEqual(periodRange('last-year', '2026-05-02'), { from: '2025-04-01', to: '2026-03-31' });
  assert.deepEqual(periodRange('3-months', '2026-02-10'), { from: '2025-12-01', to: '2026-02-10' });
  assert.throws(() => periodRange('custom', now, '2026-02-01', '2026-01-01'), /after/);
  assert.equal(monthsBetween('2025-11-05', '2026-02-01').length, 4);

  const save = (doc) => t.api('documents.save', { doc_date: now, ...doc });
  save({ doc_type: 'GR', supplier_id: t.supplier, lines: [t.line(10, 60)] }); // 708
  const order = save({ doc_type: 'ORDER', customer_id: t.customer, lines: [t.line(4)] }); // 472
  save({ ...t.api('documents.draftFrom', { type: 'INVOICE', sourceId: order.id }), doc_date: now,
    lines: [{ ...t.api('documents.draftFrom', { type: 'INVOICE', sourceId: order.id }).lines[0], qty: 1 }] }); // 118
  save({ doc_type: 'PO', supplier_id: t.supplier, lines: [t.line(1)] });
  save({ doc_type: 'DC', customer_id: t.customer, returnable: true, lines: [t.line(1)] });
  const d = t.api('dashboard', { period: 'this-month' });
  assert.equal(d.invoiced.today, 118);
  assert.equal(d.sales.total, 118);
  assert.equal(d.sales.average, 118);
  assert.equal(d.purchases.total, 708);
  assert.deepEqual([d.receivable.total, d.payable.total], [118, 708]);
  assert.deepEqual([d.orders.count, d.orders.value, d.to_invoice.value, d.pending_pos, d.returnable.count], [1, 472, 354, 1, 1]);
  const earlier = t.api('dashboard', { period: 'custom', from: '2020-01-01', to: '2020-02-29' });
  assert.deepEqual([earlier.sales.total, earlier.receivable.total, earlier.payable.total], [0, 118, 708]);
});

test('advances: ledger, adjustment, notes, refund and reports stay consistent', () => {
  const t = setup();
  t.opening(20);
  const order = t.save({ doc_type: 'ORDER', customer_id: t.customer, lines: [t.line(10)] }); // 1180
  const adv = t.api('advances.save', { direction: 'IN', party_id: t.customer, ref_doc_id: order.id, adv_date: DATE, amount: 490, tds: 10, mode: 'UPI' });
  assert.match(adv.adv_no, /^ADR\//);
  assert.equal(t.balance('Acme'), -500);
  const sheet = () => t.api('reports.run', { key: 'balance-sheet', to: DATE }).rows.map((r) => r.cells || r);
  assert.ok(sheet().some((r) => r[0] === 'Advances from Customers' && r[2] === 500));
  const totals = () => sheet().filter((r) => /^Total/.test(r[0])).map((r) => r[2]);
  assert.equal(totals()[0], totals()[1], 'balance sheet balances');

  const invoice = t.save(t.api('documents.draftFrom', { type: 'INVOICE', sourceId: order.id }));
  assert.equal(t.doc(invoice.id).balance, 1180);
  const [free] = t.api('advances.available', { doc_id: invoice.id });
  assert.equal(free.unused, 500);
  const adjust = (amount) => t.api('advances.adjust', { id: free.id, doc_id: invoice.id, amount, use_date: DATE });
  assert.throws(() => adjust(501), /unused/);
  adjust(400);
  assert.equal(t.doc(invoice.id).balance, 780);
  assert.equal(t.doc(invoice.id).progress, 'Part paid');
  assert.equal(t.balance('Acme'), 680, 'adjusting posts nothing');
  assert.throws(() => t.api('documents.cancel', { id: invoice.id }), /advance adjusted/);
  assert.throws(() => t.api('advances.cancel', { id: free.id }), /Undo that first/);
  assert.throws(() => t.api('payments.save', { doc_id: invoice.id, direction: 'IN', pay_date: DATE, amount: 781, mode: 'Cash' }), /780/);

  // A full credit note leaves the adjusted advance refundable; taking it back frees the advance.
  const note = t.save({ ...t.api('documents.draftFrom', { type: 'CN', sourceId: invoice.id }), affects_stock: true });
  assert.equal(t.doc(invoice.id).balance, -400);
  const [use] = t.api('advances.uses', { id: free.id });
  t.api('advances.undo', { id: use.id });
  assert.equal(t.doc(invoice.id).balance, 0);
  assert.equal(t.api('advances.available', { doc_id: invoice.id })[0].unused, 500);

  t.api('advances.refund', { id: free.id, amount: 500, use_date: DATE, mode: 'Bank Transfer' });
  assert.equal(t.balance('Acme'), 0);
  assert.equal(t.api('advances.list')[0].unused, 0);
  const register = t.api('reports.run', { key: 'payment-register', from: '2026-04-01', to: DATE });
  assert.equal(register.rows.length, 3); // advance, refund, total
  t.api('advances.undo', { id: t.api('advances.uses', { id: free.id })[0].id });
  t.api('advances.cancel', { id: free.id });
  assert.equal(t.balance('Acme'), 0);
  assert.equal(t.api('documents.get', { id: note.id }).status, 'active');
  t.books();
});

test('advance to a supplier adjusts against the goods receipt', () => {
  const t = setup();
  const adv = t.api('advances.save', { direction: 'OUT', party_id: t.supplier, adv_date: DATE, amount: 300, mode: 'Cash' });
  assert.equal(t.balance('Steel Supply'), 300);
  const gr = t.save({ doc_type: 'GR', supplier_id: t.supplier, lines: [t.line(10, 60)] }); // 708
  t.api('advances.adjust', { id: adv.id, doc_id: gr.id, amount: 300, use_date: DATE });
  assert.equal(t.doc(gr.id).balance, 408);
  assert.equal(t.balance('Steel Supply'), -408);
  assert.throws(() => t.api('advances.adjust', { id: adv.id, doc_id: gr.id, amount: 1, use_date: DATE }), /unused/);
  assert.match(t.api('print.build', { kind: 'advance', id: adv.id }).html, /ADVANCE PAYMENT VOUCHER/);
  t.books();
});

test('purchase history of a part, and the material transaction register', () => {
  const t = setup();
  const gr = (doc_date, qty, rate) => t.save({ doc_type: 'GR', supplier_id: t.supplier, doc_date, lines: [t.line(qty, rate)] });
  gr('2026-04-10', 10, 60);
  gr('2026-06-05', 20, 75);
  const h = t.api('purchases.history', { part_id: t.part, from: '2026-04-01', to: '2026-06-30' });
  assert.deepEqual([h.summary.qty, h.summary.value, h.summary.average_rate, h.summary.last_rate], [30, 2100, 70, 75]);
  assert.deepEqual(h.months.map((m) => [m.month, m.qty, m.value]), [['2026-04', 10, 600], ['2026-05', 0, 0], ['2026-06', 20, 1500]]);
  assert.deepEqual(h.suppliers, [{ name: 'Steel Supply', qty: 30, value: 2100 }]);

  const dc = t.save({ doc_type: 'DC', customer_id: t.customer, doc_date: '2026-06-10', lines: [t.line(5)] });
  t.save({ ...t.api('documents.draftFrom', { type: 'INVOICE', sourceId: dc.id }), doc_date: '2026-06-11' });
  t.api('stock.scrap', { part_id: t.part, qty: 2, reason: 'Bent', scrap_date: '2026-06-12' });
  const run = (type) => t.api('stock.transactions', { part_id: t.part, from: '2026-05-01', to: '2026-06-30', type });
  const all = run('');
  assert.deepEqual(all.summary, { opening: 10, in: 20, out: 7, closing: 23 });
  assert.deepEqual(all.rows.map((r) => [r.type, r.in, r.out, r.billed, r.balance]), [
    ['Goods receipt', 20, 0, 0, 30], ['Delivery challan', 0, 5, 0, 25], ['Invoiced from challan', 0, 0, 5, null], ['Scrapped', 0, 2, 0, 23]]);
  assert.equal(run('out').rows.length, 2);
  assert.equal(run('invoiced').rows.length, 1);
  assert.equal(run('scrap').rows[0].note, 'Bent');
  assert.equal(t.api('stock.transactions', { from: '2026-04-01', to: '2026-04-30' }).summary, null);
  assert.throws(() => t.api('purchases.history', { from: '2026-04-01', to: '2026-04-30' }), /Choose a part/);
});

test('payments list only what is still owed, with everything already deducted', () => {
  const t = setup();
  t.opening(10);
  const open = () => t.api('payments.open');
  const invoice = t.save({ doc_type: 'INVOICE', customer_id: t.customer, lines: [t.line(2)] }); // 236
  const gr = t.save({ doc_type: 'GR', supplier_id: t.supplier, lines: [t.line(10, 60)] }); // 708
  assert.deepEqual(open().map((d) => [d.doc_no, d.balance]), [[invoice.doc_no, 236], [gr.doc_no, 708]]);
  const pay = (doc_id, direction, amount) => t.api('payments.save', { doc_id, direction, amount, pay_date: DATE, mode: 'UPI' });
  pay(invoice.id, 'IN', 100);
  assert.deepEqual([open()[0].paid, open()[0].balance], [100, 136]);
  pay(invoice.id, 'IN', 136);
  assert.deepEqual(open().map((d) => d.doc_no), [gr.doc_no], 'a settled invoice drops off');
  t.api('advances.save', { direction: 'OUT', party_id: t.supplier, adv_date: DATE, amount: 50, mode: 'Cash' });
  assert.equal(open()[0].available, 50);
  pay(gr.id, 'OUT', 708);
  assert.equal(open().length, 0);
});

test('bank details print on quote, invoice and proforma; seal and signature can be set per document', () => {
  const t = setup();
  t.opening(10);
  const png = 'data:image/png;base64,iVBORw0KGgo=';
  t.api('settings.saveImage', { key: 'seal', dataUrl: png });
  t.api('settings.saveImage', { key: 'signature', dataUrl: png });
  t.api('settings.saveCompany', { name: 'EDAC Test', state_code: '33', bank_holder: 'EDAC Holder', bank_name: 'Sample Bank',
    bank_account: '000111', bank_ifsc: 'SMPL0000001' });
  const html = (id) => t.api('print.build', { kind: 'doc', id }).html;
  const make = (doc_type, party = {}) => t.save({ doc_type, customer_id: t.customer, ...party, lines: [t.line(1)] }).id;
  ['QUOTE', 'INVOICE', 'PI'].forEach((type) => assert.match(html(make(type)), /Account Name: EDAC Holder<br>Bank: Sample Bank<br>A\/c No: 000111/, type));
  const po = t.save({ doc_type: 'PO', supplier_id: t.supplier, lines: [t.line(1, 60)] }).id;
  [po, make('DC')].forEach((id) => assert.doesNotMatch(html(id), /Bank Details/));

  [po, make('QUOTE'), make('INVOICE'), make('PI'), make('DC')].forEach((id) => {
    assert.match(html(id), /alt="seal"/);
    assert.match(html(id), /alt="signature"/);
    t.api('documents.setMarks', { id, seal: false, signature: true });
    assert.doesNotMatch(html(id), /alt="seal"/);
    assert.match(html(id), /alt="signature"/);
  });
  // A tick on the document wins over the general setting.
  t.api('settings.saveOptions', { print_seal: false, print_signature: false });
  const quote = make('QUOTE');
  assert.doesNotMatch(html(quote), /alt="(seal|signature)"/);
  t.api('documents.setMarks', { id: quote, seal: true, signature: false });
  assert.match(html(quote), /alt="seal"/);
});

test('enquiry: no prices or accounts, becomes a quotation, can be closed', () => {
  const t = setup();
  const enq = t.save({ doc_type: 'ENQ', customer_id: t.customer, ref_no: 'CUST-ENQ-7', subject: 'Brackets for line 2', lines: [{ part_id: t.part, qty: 25 }, { description: 'Special fixture', qty: 1 }] });
  assert.equal(enq.doc_no, 'ENQ/26-27/0001');
  const saved = t.doc(enq.id);
  assert.equal(saved.progress, 'Open');
  assert.equal(saved.total, 0);
  assert.equal(t.api('ledger.trialBalance').dr, 0); // nothing posted
  const html = t.api('print.build', { kind: 'doc', id: enq.id }).html;
  assert.match(html, /ENQUIRY/);
  assert.match(html, /Brackets for line 2/);
  assert.doesNotMatch(html, /Total \(INR\)|Rate/);

  const draft = t.api('documents.draftFrom', { type: 'QUOTE', sourceId: enq.id });
  assert.equal(draft.ref_no, 'CUST-ENQ-7'); // the customer's reference carries over
  assert.equal(draft.lines[0].rate, 100); // the part's sale rate
  assert.equal(draft.lines[0].tax_percent, 18);
  const quote = t.save(draft);
  assert.equal(t.doc(enq.id).progress, 'Quoted');
  assert.equal(t.doc(quote.id).source_no, enq.doc_no);
  assert.throws(() => t.api('documents.cancel', { id: enq.id }), /already used/);
  t.api('documents.cancel', { id: quote.id });
  assert.equal(t.doc(enq.id).progress, 'Open');
  t.api('documents.close', { id: enq.id, closed: true });
  assert.equal(t.doc(enq.id).progress, 'Closed');
  assert.throws(() => t.api('documents.draftFrom', { type: 'QUOTE', sourceId: enq.id }), /Reopen/);

  // A prospect that is not a customer yet.
  const prospect = t.save({ doc_type: 'ENQ', party_name: 'New Prospect Ltd', lines: [{ description: 'Gear', qty: 3 }] });
  assert.equal(t.doc(prospect.id).customer_id, null);
  assert.equal(t.save(t.api('documents.draftFrom', { type: 'QUOTE', sourceId: prospect.id })).doc_no, 'QT/26-27/0002'); // the second quotation of the test
});

test('order acknowledgement shows the advance received and the balance pending', () => {
  const t = setup();
  t.opening(20);
  const order = t.save({ doc_type: 'ORDER', customer_id: t.customer, ref_no: 'PO-55', lines: [t.line(10)] }); // 1180
  const html = () => t.api('print.build', { kind: 'ack', id: order.id }).html;
  assert.match(html(), /ORDER ACKNOWLEDGEMENT/);
  assert.match(html(), /No advance received yet/);
  assert.match(html(), /Balance pending<\/th><th class="n">1,180.00/);

  const adv = t.api('advances.save', { direction: 'IN', party_id: t.customer, ref_doc_id: order.id, adv_date: DATE, amount: 390, tds: 10, mode: 'UPI', txn_ref: 'UTR123' });
  assert.equal(t.api('advances.list')[0].order_no, order.doc_no); // it is in the Advances module
  assert.equal(t.doc(order.id).advance_paid, 400);
  assert.equal(t.doc(order.id).advance_pending, 780);
  assert.match(html(), new RegExp(adv.adv_no));
  assert.match(html(), /UTR123/);
  assert.match(html(), /Advance received<\/td><td class="n">400.00/);
  assert.match(html(), /Balance pending<\/th><th class="n">780.00/);

  t.api('advances.refund', { id: adv.id, amount: 100, use_date: DATE, mode: 'Cash' }); // money given back is no longer paid
  assert.equal(t.doc(order.id).advance_pending, 880);

  const inv = t.save(t.api('documents.draftFrom', { type: 'INVOICE', sourceId: order.id })); // invoice straight from the order
  assert.equal(inv.doc_no, 'INV/26-27/0001');
  assert.equal(t.doc(order.id).progress, 'Completed');
  assert.throws(() => t.api('print.build', { kind: 'ack', id: inv.id }), /sales order/);
  t.api('documents.setMarks', { id: order.id, seal: false, signature: false });
  assert.doesNotMatch(html(), /alt="seal"/);
});
