'use strict';
// Dashboard, stock, payments and ledgers.

const MODES = ['Bank Transfer', 'UPI', 'Cheque', 'Cash', 'Card'];
const drcr = (v) => `${inr(Math.abs(v))} ${v >= 0 ? 'Dr' : 'Cr'}`;

const MOVE_NAMES = { CUSTGR: 'Customer receipt', DC: 'Delivery challan', 'REVERSE CUSTGR': 'Reverse customer receipt', 'REVERSE DC': 'Reverse challan', JOBRETURN: 'Returned on challan', 'REVERSE JOBRETURN': 'Return undone' };
const moveType = (m) => MOVE_NAMES[m.reason] || m.reason;

function scrapStock(rows, part, done) {
  const available = rows.filter((r) => r.on_hand > 0);
  if (!available.length) { toast('There is nothing in stock to scrap', 'error'); return; }
  const body = h('div', { class: 'grid' },
    field({ name: 'part_id', label: 'Part', type: 'select', cls: 'wide', options: available.map((r) => [r.id, `${r.part_no} — ${r.name} (${r.on_hand} ${r.uom} in stock)`]) }, part?.id),
    field({ name: 'scrap_date', label: 'Date', type: 'date' }, today()),
    field({ name: 'qty', label: 'Quantity to scrap', type: 'number' }),
    field({ name: 'reason', label: 'Reason *', cls: 'full' }));
  modal('Move to scrap', body, async (v) => {
    await api('stock.scrap', { ...v, part_id: Number(v.part_id) });
    toast('Moved to scrap');
    done();
  });
}

VIEWS.scrap = async () => {
  const [rows, stock] = await Promise.all([api('stock.scrapList'), api('stock.list')]);
  const holder = h('div');
  const restore = async (row) => {
    if (!(await confirmAction(`Return ${row.qty} ${row.uom} of ${row.part_no} to stock?`, 'Return to stock'))) return;
    await api('stock.unscrap', { id: row.id });
    VIEWS.scrap();
  };
  let query = '';
  const visible = () => rows.filter((r) => matches(r, query));
  const draw = () => holder.replaceChildren(table([['Date', (r) => day(r.scrap_date)], ['Part No', 'part_no'], ['Name', 'name'],
    ['Qty', (r) => `${r.qty} ${r.uom}`, 'n'], ['Value', (r) => inr(r.value), 'n'], ['Reason', 'reason'],
    ['', (r) => (r.status === 'active' ? h('button', { class: 'small', onclick: () => restore(r) }, 'Return to stock') : badge('Restored')), 'n']],
  visible()));
  draw();
  show(h('div', { class: 'bar' }, h('h1', null, 'Scrap'), searchBox((q) => { query = q; draw(); }),
    excelButton('Scrap', () => sheet('Scrap', [['Date', (r) => day(r.scrap_date)], ['Part No', 'part_no'], ['Name', 'name'], ['Qty', 'qty'], ['UoM', 'uom'],
      ['Value', 'value'], ['Reason', 'reason'], ['Status', (r) => (r.status === 'active' ? 'Scrapped' : 'Restored')]], visible())),
    h('button', { class: 'primary', onclick: () => scrapStock(stock, null, () => VIEWS.scrap()) }, 'Move to scrap')),
  h('p', { class: 'muted' }, 'Scrapped quantity is taken out of stock. The Scrap Register report is under Financial Reports.'), holder);
};

async function stockHistory(part) {
  const moves = await api('stock.moves', { part_id: part.id });
  const excel = excelButton(`Stock history ${part.part_no}`, () => sheet(part.part_no, [['Date', (m) => day(m.move_date)],
    ['Type', moveType], ['Reference', (m) => m.doc_no || m.note], ['Qty', 'qty'], ['Balance', 'balance']], moves));
  modal(`Stock history — ${part.part_no}`, h('div', null, excel, table([['Date', (m) => day(m.move_date)], ['Type', moveType], ['Reference', (m) => m.doc_no || m.note],
    ['Qty', 'qty', 'n'], ['Balance', 'balance', 'n']], moves)), null);
}

function adjustStock(rows, part) {
  if (!rows.length) { toast('Add a part that keeps stock first', 'error'); return; }
  const body = h('div', { class: 'grid' },
    field({ name: 'part_id', label: 'Part', type: 'select', cls: 'wide', options: rows.map((r) => [r.id, `${r.part_no} — ${r.name} (now ${r.on_hand})`]) }, part?.id),
    field({ name: 'move_date', label: 'Date', type: 'date' }, today()),
    field({ name: 'counted', label: 'Quantity actually in stock', type: 'number' }),
    field({ name: 'unit_cost', label: 'Unit cost (when adding)', type: 'number' }),
    field({ name: 'note', label: 'Reason *', cls: 'wide' }, 'Opening stock'));
  modal('Opening stock / correction', body, async (v) => {
    await api('stock.adjust', { ...v, part_id: Number(v.part_id) });
    toast('Stock updated');
    VIEWS.stock();
  });
}

VIEWS.stock = async () => {
  const rows = await api('stock.list');
  const holder = h('div');
  const draw = (q) => holder.replaceChildren(table([['Part No', 'part_no'], ['Name', 'name'], ['Category', 'category'],
    ['In stock', (r) => h('span', { class: r.low ? 'warn' : null }, `${r.on_hand} ${r.uom}`), 'n'],
    ['Out on challan', (r) => (r.out_qty ? `${r.out_qty} ${r.uom}` : ''), 'n'],
    ['Avg cost', (r) => inr(r.avg_cost), 'n'], ['Value', (r) => inr(r.value), 'n'],
    ['', (r) => [h('button', { class: 'small', onclick: (e) => { e.stopPropagation(); adjustStock(rows, r); } }, 'Correct'), ' ',
      h('button', { class: 'small', onclick: (e) => { e.stopPropagation(); scrapStock(rows, r, () => VIEWS.stock()); } }, 'Scrap'), ' ',
      h('button', { class: 'small', onclick: (e) => { e.stopPropagation(); showPurchaseHistory(r.id); } }, 'Purchases')], 'n']],
  rows.filter((r) => matches(r, q)), stockHistory));
  draw('');
  let query = '';
  show(h('div', { class: 'bar' }, h('h1', null, 'Stock'), searchBox((q) => { query = q; draw(q); }),
    excelButton('Stock', () => sheet('Stock', [['Part No', 'part_no'], ['Name', 'name'], ['Category', 'category'], ['In Stock', 'on_hand'],
      ['UoM', 'uom'], ['Out on Challan', 'out_qty'], ['Avg Cost', 'avg_cost'], ['Value', 'value']], rows.filter((r) => matches(r, query)))),
    h('button', { class: 'primary', onclick: () => adjustStock(rows) }, 'Opening stock / correction')),
  h('p', { class: 'muted' }, 'Goods receipts add to stock; delivery challans and invoices take from it. Click a part to see its history.'), holder);
};

// doc is an invoice or goods receipt with a balance.
function recordPayment(doc, done) {
  const refund = doc.balance < 0;
  const direction = (doc.doc_type === 'INVOICE') !== refund ? 'IN' : 'OUT';
  const body = h('div', { class: 'grid' },
    h('div', { class: 'full' }, `${doc.doc_no} — ${doc.party_name} — ${refund ? 'refundable' : 'due'} ₹ ${inr(Math.abs(doc.balance))}`),
    field({ name: 'pay_date', label: 'Date', type: 'date' }, today()),
    field({ name: 'amount', label: 'Amount', type: 'number' }, Math.abs(doc.balance)),
    refund ? null : field({ name: 'tds', label: 'TDS deducted', type: 'number' }, 0),
    refund ? null : field({ name: 'other_deduction', label: 'Other deductions', type: 'number' }, 0),
    field({ name: 'mode', label: 'Mode of Payment', type: 'select', options: MODES.map((m) => [m, m]) }),
    field({ name: 'txn_ref', label: 'Transaction / Cheque No' }),
    field({ name: 'remarks', label: 'Note', cls: 'wide' }));
  modal(direction === 'IN' ? 'Money received' : 'Money paid', body, async (v) => {
    const saved = await api('payments.save', { ...v, doc_id: doc.id, direction });
    toast(`${saved.pay_no} saved`);
    done();
  });
}

const paymentState = { tab: 'INVOICE' };

VIEWS.payments = async () => {
  const [rows, open] = await Promise.all([api('payments.list'), api('payments.open')]);
  const holder = h('div');
  let query = '';
  const sales = paymentState.tab === 'INVOICE';
  const history = paymentState.tab === 'history';
  const small = (label, onclick, cls = 'small') => h('button', { class: cls, onclick: (e) => { e.stopPropagation(); onclick(); } }, label);
  const due = open.filter((d) => d.doc_type === paymentState.tab);
  const visible = () => (history ? rows : due).filter((r) => matches(r, query));
  const owed = (type) => open.filter((d) => d.doc_type === type).reduce((s, d) => s + d.balance, 0);
  const tab = (key, label) => h('button', { class: paymentState.tab === key ? 'primary' : '', onclick: () => { paymentState.tab = key; VIEWS.payments(); } }, label);

  // What is still to be received or paid, bill by bill, with everything already deducted.
  const columns = [[sales ? 'Invoice' : 'Goods Receipt', 'doc_no'], ...(sales ? [] : [['Supplier Invoice', 'ref_no']]),
    [sales ? 'Customer' : 'Supplier', 'party_name'], ['Date', (r) => day(r.doc_date)],
    ['Due', (r) => h('span', { class: r.balance > 0 && r.due_date < today() ? 'warn' : null }, day(r.due_date))],
    ['Bill Amount', (r) => inr(r.total), 'n'],
    ...(sales ? [['Debit Note', (r) => (r.debit ? inr(r.debit) : ''), 'n'], ['Credit Note', (r) => (r.credit ? inr(r.credit) : ''), 'n']]
      : [['Debit Note', (r) => (r.credit ? inr(r.credit) : ''), 'n']]),
    [sales ? 'Received' : 'Paid', (r) => (r.paid ? inr(r.paid) : ''), 'n'], ['Advance', (r) => (r.advance ? inr(r.advance) : ''), 'n'],
    ['Balance', (r) => (r.balance < 0 ? `${inr(-r.balance)} to refund` : inr(r.balance)), 'n'],
    ['', (r) => [
      r.balance > 0 && r.available > 0 ? [small('Use advance', () => adjustAdvance({ doc: r }, VIEWS.payments)), ' '] : null,
      small(r.balance < 0 ? 'Refund' : sales ? 'Receive' : 'Pay', () => recordPayment(r, VIEWS.payments), 'small primary')], 'n']];

  const past = [['Number', 'pay_no'], ['Date', (r) => day(r.pay_date)], ['Type', (r) => (r.direction === 'IN' ? 'Received' : 'Paid')],
    ['Party', 'party_name'], ['Against', 'doc_no'], ['Mode', 'mode'], ['Amount', (r) => inr(r.amount), 'n'],
    ['TDS', (r) => inr(r.tds), 'n'], ['Status', (r) => (r.status === 'active' ? '' : badge('Cancelled'))],
    ['', (r) => [
      h('button', { class: 'small', onclick: () => preview({ kind: 'payment', id: r.id }) }, 'Print'), ' ',
      r.status === 'active' ? h('button', { class: 'small danger', onclick: async () => {
        if (!(await confirmAction(`Cancel payment ${r.pay_no}?`, 'Cancel payment'))) return;
        await api('payments.cancel', { id: r.id });
        VIEWS.payments();
      } }, 'Cancel') : null], 'n']];

  const draw = () => holder.replaceChildren(history ? table(past, visible())
    : table(columns, visible(), (r) => editDocument(r.doc_type, { id: r.id }), sales ? 'Nothing is due from customers.' : 'Nothing is due to suppliers.'));
  draw();
  const excel = history ? excelButton('Payments', () => sheet('Payments', [['Number', 'pay_no'], ['Date', (r) => day(r.pay_date)],
    ['Type', (r) => (r.direction === 'IN' ? 'Received' : 'Paid')], ['Party', 'party_name'], ['Against', 'doc_no'], ['Mode', 'mode'],
    ['Transaction ID', 'txn_ref'], ['Amount', 'amount'], ['TDS', 'tds'], ['Other Deductions', 'other_deduction'], ['Status', 'status']], visible()))
    : excelButton(sales ? 'Receivables' : 'Payables', () => sheet(sales ? 'Receivables' : 'Payables', [['Number', 'doc_no'], ['Party', 'party_name'],
      ['Date', (r) => day(r.doc_date)], ['Due', (r) => day(r.due_date)], ['Bill Amount', 'total'],
      ['Debit Note', (r) => (sales ? r.debit : r.credit)], ...(sales ? [['Credit Note', 'credit']] : []),
      [sales ? 'Received' : 'Paid', 'paid'], ['Advance', 'advance'], ['Balance', 'balance']], visible()));

  show(h('div', { class: 'bar' }, h('h1', null, 'Payments'), searchBox((q) => { query = q; draw(); }), excel),
    h('div', { class: 'bar period' }, tab('INVOICE', `To receive from customers — ${inr(owed('INVOICE'))}`),
      tab('GR', `To pay suppliers — ${inr(owed('GR'))}`), tab('history', 'Payment history')),
    history ? [] : h('p', { class: 'muted' }, 'A bill leaves this list once it is fully settled. Click a row to open it.'),
    holder);
};

function editLedger(groups, ledger) {
  const fixed = !!(ledger && (ledger.system_key || ledger.customer_id || ledger.supplier_id));
  const body = h('div', { class: 'grid' },
    field({ name: 'name', label: 'Ledger Name', cls: 'wide', disabled: fixed }, ledger?.name),
    field({ name: 'group_id', label: 'Under Group', type: 'select', options: groups.map((g) => [g.id, g.name]), disabled: fixed }, ledger?.group_id),
    field({ name: 'opening_balance', label: 'Opening Balance', type: 'number' }, ledger?.opening_balance ?? 0),
    field({ name: 'opening_type', label: 'Dr / Cr', type: 'select', options: [['Dr', 'Dr'], ['Cr', 'Cr']] }, ledger?.opening_type));
  modal(ledger ? 'Edit ledger' : 'New ledger', body, async (v) => {
    await api('ledger.save', { ...v, id: ledger?.id });
    VIEWS.ledgers();
  });
}

async function statement(id, from = '', to = '') {
  const s = await api('ledger.statement', { id, from, to });
  const range = h('div', { class: 'bar' }, h('h1', null, s.ledger.name),
    h('input', { type: 'date', name: 'from', value: from, style: 'width:auto', 'aria-label': 'From' }),
    h('input', { type: 'date', name: 'to', value: to, style: 'width:auto', 'aria-label': 'To' }),
    h('button', { onclick: () => { const v = values(range); statement(id, v.from, v.to); } }, 'Show'),
    h('button', { onclick: () => preview({ kind: 'statement', id, from, to }) }, 'Print / PDF'),
    excelButton(`Statement ${s.ledger.name}`, () => {
      const data = sheet('Statement', [['Date', (r) => day(r.voucher_date)], ['Voucher', 'voucher_no'], ['Type', 'voucher_type'],
        ['Narration', 'narration'], ['Debit', (r) => r.dr || ''], ['Credit', (r) => r.cr || ''], ['Balance (Dr +, Cr -)', 'balance']], s.rows);
      data.rows.unshift(['', '', '', 'Opening balance', '', '', s.opening]);
      data.rows.push({ cells: ['', '', '', 'Closing balance', '', '', s.closing], bold: true });
      return data;
    }),
    h('button', { onclick: () => VIEWS.ledgers() }, 'Back'));
  show(range, h('p', null, `Opening ${drcr(s.opening)}  •  Closing ${drcr(s.closing)}`),
    table([['Date', (r) => day(r.voucher_date)], ['Voucher', 'voucher_no'], ['Type', 'voucher_type'], ['Narration', 'narration'],
      ['Debit', (r) => (r.dr ? inr(r.dr) : ''), 'n'], ['Credit', (r) => (r.cr ? inr(r.cr) : ''), 'n'], ['Balance', (r) => drcr(r.balance), 'n']], s.rows));
}

VIEWS.ledgers = async () => {
  const [rows, groups] = await Promise.all([api('ledger.list'), api('ledger.groups')]);
  const holder = h('div');
  const draw = (q) => holder.replaceChildren(table([['Ledger', 'name'], ['Group', 'group_name'], ['Balance', (r) => drcr(r.balance), 'n'],
    ['', (r) => h('button', { class: 'small', onclick: (e) => { e.stopPropagation(); editLedger(groups, r); } }, 'Edit'), 'n']],
  rows.filter((r) => matches(r, q)), (r) => statement(r.id)));
  draw('');
  let query = '';
  show(h('div', { class: 'bar' }, h('h1', null, 'Ledgers'), searchBox((q) => { query = q; draw(q); }),
    excelButton('Ledgers', () => sheet('Ledgers', [['Ledger', 'name'], ['Group', 'group_name'], ['Balance (Dr +, Cr -)', 'balance']],
      rows.filter((r) => matches(r, query)))),
    h('button', { class: 'primary', onclick: () => editLedger(groups) }, 'New Ledger')), holder);
};

VIEWS.vouchers = async () => {
  const [rows, ledgers] = await Promise.all([api('ledger.vouchers'), api('ledger.list')]);
  const journal = () => {
    const options = [['', '— ledger —'], ...ledgers.map((l) => [l.id, l.name])];
    const lines = h('div');
    const add = () => lines.append(h('div', { class: 'grid jl', style: 'grid-template-columns:2fr 1fr 1fr;margin-bottom:6px' },
      field({ name: 'ledger_id', label: 'Ledger', type: 'select', options }),
      field({ name: 'dr', label: 'Debit', type: 'number' }), field({ name: 'cr', label: 'Credit', type: 'number' })));
    add(); add();
    const top = h('div', { class: 'grid' }, field({ name: 'voucher_date', label: 'Date', type: 'date' }, today()),
      field({ name: 'narration', label: 'Narration', cls: 'wide' }));
    modal('Journal entry (expenses, contra, etc.)', h('div', null, top, lines,
      h('button', { type: 'button', class: 'small', onclick: add }, '+ Line')), async () => {
      await api('ledger.journal', { ...values(top), entries: [...lines.querySelectorAll('.jl')].map(values) });
      VIEWS.vouchers();
    });
  };
  show(h('div', { class: 'bar' }, h('h1', null, 'Vouchers'), excelButton('Vouchers', () => sheet('Vouchers', [['Date', (r) => day(r.voucher_date)],
    ['Voucher No', 'voucher_no'], ['Type', 'voucher_type'], ['Narration', 'narration'], ['Amount', 'amount']], rows)),
  h('button', { class: 'primary', onclick: journal }, 'Journal Entry')),
    table([['Date', (r) => day(r.voucher_date)], ['Voucher No', 'voucher_no'], ['Type', 'voucher_type'], ['Narration', 'narration'],
      ['Amount', (r) => inr(r.amount), 'n'], ['', (r) => (r.source_type === 'MANUAL' ? h('button', { class: 'small danger', onclick: async () => {
        if (!(await confirmAction(`Delete journal ${r.voucher_no} permanently?`, 'Delete'))) return;
        await api('ledger.deleteJournal', { id: r.id });
        VIEWS.vouchers();
      } }, 'Delete') : ''), 'n']], rows));
};

VIEWS['trial-balance'] = async () => {
  const t = await api('ledger.trialBalance');
  show(h('div', { class: 'bar' }, h('h1', null, 'Trial Balance'),
    excelButton('Trial Balance', () => sheet('Trial Balance', [['Ledger', 'name'], ['Group', 'group_name'],
      ['Debit', (r) => r.dr || ''], ['Credit', (r) => r.cr || '']], t.rows))),
    table([['Ledger', 'name'], ['Group', 'group_name'], ['Debit', (r) => (r.dr ? inr(r.dr) : ''), 'n'], ['Credit', (r) => (r.cr ? inr(r.cr) : ''), 'n']],
      [...t.rows, { name: h('b', null, 'Total'), group_name: '', dr: t.dr, cr: t.cr }]),
    t.dr !== t.cr ? h('p', { class: 'muted' }, 'Totals differ because ledger opening balances do not add up to zero.') : []);
};
