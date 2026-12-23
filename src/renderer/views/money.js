'use strict';
// Dashboard, stock, payments and ledgers.

const MODES = ['Bank Transfer', 'UPI', 'Cheque', 'Cash', 'Card'];
const drcr = (v) => `${inr(Math.abs(v))} ${v >= 0 ? 'Dr' : 'Cr'}`;

const MOVE_NAMES = { CUSTGR: 'Customer receipt', DC: 'Delivery challan', 'REVERSE CUSTGR': 'Reverse customer receipt', 'REVERSE DC': 'Reverse challan', JOBRETURN: 'Returned on challan', 'REVERSE JOBRETURN': 'Return undone' };
const moveType = (m) => MOVE_NAMES[m.reason] || m.reason;

function scrapStock(rows, part, done, entry) {
  // What is being edited counts as in stock again.
  const available = rows.map((r) => (entry?.part_id === r.id ? { ...r, on_hand: Math.round((r.on_hand + entry.qty) * 1000) / 1000 } : r))
    .filter((r) => r.on_hand > 0);
  if (!available.length) { toast('There is nothing in stock to scrap', 'error'); return; }
  const body = h('div', { class: 'grid' },
    field({ name: 'part_id', label: 'Item', type: 'select', cls: 'wide', options: available.map((r) => [r.id, `${r.part_no} — ${r.name} (${r.on_hand} ${r.uom} in stock)`]) }, entry?.part_id ?? part?.id),
    field({ name: 'scrap_date', label: 'Date', type: 'date' }, entry?.scrap_date || today()),
    field({ name: 'qty', label: 'Quantity to scrap', type: 'number' }, entry?.qty),
    field({ name: 'reason', label: 'Reason *', cls: 'full' }, entry?.reason));
  modal(entry ? 'Edit scrap entry' : 'Move to scrap', body, async (v) => {
    await api('stock.scrap', { ...v, id: entry?.id, part_id: Number(v.part_id) });
    toast(entry ? 'Scrap entry updated' : 'Moved to scrap');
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
  const draw = () => holder.replaceChildren(table([['Date', (r) => day(r.scrap_date)], ['Item No', 'part_no'], ['Name', 'name'],
    ['Qty', (r) => `${r.qty} ${r.uom}`, 'n'], ['Value', (r) => inr(r.value), 'n'], ['Reason', 'reason'],
    ['', (r) => (r.status === 'active' ? [h('button', { class: 'small', onclick: () => scrapStock(stock, null, () => VIEWS.scrap(), r) }, 'Edit'), ' ',
      h('button', { class: 'small', onclick: () => restore(r) }, 'Return to stock')] : badge('Restored')), 'n']],
  visible()));
  draw();
  show(h('div', { class: 'bar' }, h('h1', null, 'Scrap'), searchBox((q) => { query = q; draw(); }),
    excelButton('Scrap', () => sheet('Scrap', [['Date', (r) => day(r.scrap_date)], ['Item No', 'part_no'], ['Name', 'name'], ['Qty', 'qty'], ['UoM', 'uom'],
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
  if (!rows.length) { toast('Add an item that keeps stock first', 'error'); return; }
  const body = h('div', { class: 'grid' },
    field({ name: 'part_id', label: 'Item', type: 'select', cls: 'wide', options: rows.map((r) => [r.id, `${r.part_no} — ${r.name} (now ${r.on_hand})`]) }, part?.id),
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
  const draw = (q) => holder.replaceChildren(table([['Item No', 'part_no'], ['Name', 'name'], ['Category', 'category'],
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
    excelButton('Stock', () => sheet('Stock', [['Item No', 'part_no'], ['Name', 'name'], ['Category', 'category'], ['In Stock', 'on_hand'],
      ['UoM', 'uom'], ['Out on Challan', 'out_qty'], ['Avg Cost', 'avg_cost'], ['Value', 'value']], rows.filter((r) => matches(r, query)))),
    h('button', { class: 'primary', onclick: () => adjustStock(rows) }, 'Opening stock / correction')),
  h('p', { class: 'muted' }, 'Goods receipts add to stock; delivery challans and invoices take from it. Click an item to see its history.'), holder);
};

// Taxes held back from a payment: type the percentage and the amount is worked out. As many as needed.
function taxDeductions(bill, open, names, saved, onChange) {
  const round = (v) => Math.round(v * 100) / 100;
  const whole = round(bill.slabs.reduce((s, x) => s + x.taxable, 0));
  // What the tax can be worked out on: the value before tax, of this part or of the whole bill, or of one rate.
  const bases = [['Value before tax', whole],
    ...(open < bill.total ? [['Value before tax, of what is due', round((whole * open) / bill.total)]] : []),
    ...(bill.slabs.length > 1 ? bill.slabs.map((s) => [`Items at GST ${s.rate}%`, s.taxable]) : []),
    ['Bill total', bill.total]];
  const rows = h('div');
  const list = h('datalist', { id: 'deduction-names' }, names.map((n) => h('option', { value: n })));
  const add = (entry) => {
    const name = h('input', { 'aria-label': 'Tax name', list: 'deduction-names', value: entry?.name ?? 'TDS' });
    const rate = h('input', { 'aria-label': 'Tax %', type: 'number', value: entry?.rate ?? '' });
    const on = h('select', { 'aria-label': 'Tax is on' }, bases.map(([label, v]) => h('option', { value: v }, `${label} (${inr(v)})`)));
    if (entry) {
      if (!bases.some(([, v]) => v === entry.base)) on.append(h('option', { value: entry.base }, `As saved (${inr(entry.base)})`));
      on.value = String(entry.base);
    } else if (open < bill.total) on.value = String(bases[1][1]);
    const amount = h('input', { 'aria-label': 'Tax deducted', type: 'number', value: entry?.amount ?? '' });
    const work = () => { amount.value = rate.value === '' ? '' : round((Number(on.value) * Number(rate.value)) / 100); onChange(); };
    rate.addEventListener('input', work);
    on.addEventListener('change', work);
    amount.addEventListener('input', onChange);
    const row = h('div', { class: 'deduction' }, h('label', null, 'Tax', name), h('label', null, '%', rate), h('label', null, 'On', on), h('label', null, 'Deducted', amount),
      h('button', { type: 'button', class: 'small', title: 'Remove tax', onclick: () => { row.remove(); onChange(); } }, '×'));
    row.read = () => ({ name: name.value, rate: rate.value, base: Number(on.value), amount: amount.value });
    rows.append(row);
  };
  (saved || []).forEach(add);
  return {
    element: h('div', { class: 'full' }, list, rows,
      h('button', { type: 'button', class: 'small', onclick: () => add() }, '+ Add tax %')),
    read: () => [...rows.children].map((r) => r.read()).filter((r) => Number(r.amount) || Number(r.rate)),
  };
}

// doc is an invoice or goods receipt with a balance.
function billBreakdown(bill) {
  const rows = [...bill.slabs.flatMap((s) => [[`Items at GST ${s.rate}%`, s.taxable, s.tax],
    ...(s.other_name ? [[`${s.other_name} ${s.other_rate}%`, '', s.other_tax]] : [])]),
  ...(bill.pre_tax_total ? [[`${bill.pre_tax_name} ${bill.pre_tax_percent}% (before GST)`, '', bill.pre_tax_total]] : []),
  ...bill.charges.map((c) => [`${c.description}${c.tax_percent ? ` (GST ${c.tax_percent}%)` : ' (no tax)'}`, c.amount, c.tax_amount])];
  return h('div', { class: 'full breakdown' },
    table([['Bill made of', (r) => r[0]], ['Value', (r) => (r[1] === '' ? '' : inr(r[1])), 'n'], ['Tax', (r) => inr(r[2]), 'n']], rows),
    h('p', null, `Bill ${inr(bill.total)}  •  Paid so far ${inr(bill.paid_total)}  •  Balance ${inr(bill.balance)}`),
    bill.payments.length ? table([['Earlier payment', 'pay_no'], ['Date', (r) => day(r.pay_date)], ['Mode', 'mode'],
      ['Amount', (r) => inr(r.amount + r.tds + r.other_deduction), 'n']], bill.payments) : null);
}

async function recordPayment(doc, done, pay) {
  const found = await api('payments.bill', { id: doc.id });
  const bill = { ...found, payments: found.history, paid_total: found.paid };
  // When a payment is edited, what it settled counts as open again.
  const settles = (doc.doc_type === 'INVOICE') === (pay?.direction === 'IN');
  const refund = pay ? !settles : doc.balance < 0;
  const direction = pay ? pay.direction : (doc.doc_type === 'INVOICE') !== refund ? 'IN' : 'OUT';
  const gross = pay ? pay.amount + pay.tds + pay.other_deduction : 0;
  const open = Math.round((pay ? (refund ? gross - doc.balance : doc.balance + gross) : Math.abs(doc.balance)) * 100) / 100;
  const body = h('div', { class: 'grid' },
    h('div', { class: 'full' }, `${doc.doc_no} — ${doc.party_name} — ${refund ? 'refundable' : 'due'} ₹ ${inr(open)}`),
    field({ name: 'pay_date', label: 'Date', type: 'date' }, pay?.pay_date || today()),
    field({ name: 'amount', label: 'Amount', type: 'number' }, pay ? pay.amount : open),
    refund ? null : field({ name: 'tds', label: 'TDS deducted', type: 'number' }, pay?.tds ?? 0),
    refund ? null : field({ name: 'other_deduction', label: 'Other deductions', type: 'number' }, pay?.other_deduction ?? 0),
    field({ name: 'mode', label: 'Mode of Payment', type: 'select', options: MODES.map((m) => [m, m]) }, pay?.mode),
    field({ name: 'txn_ref', label: 'Transaction / Cheque No' }, pay?.txn_ref),
    field({ name: 'remarks', label: 'Note', cls: 'wide' }, pay?.remarks));
  let taxes = null;
  if (!refund) {
    const box = (name) => body.querySelector(`[name="${name}"]`);
    // The amount follows the deductions until it is typed by hand.
    let typed = !!pay;
    const settle = () => {
      const lines = taxes.read();
      box('tds').readOnly = lines.length > 0;
      if (lines.length) box('tds').value = Math.round(lines.reduce((s, l) => s + (Number(l.amount) || 0), 0) * 100) / 100;
      else if (box('tds').dataset.worked) box('tds').value = 0;
      box('tds').dataset.worked = lines.length ? '1' : '';
      if (!typed) box('amount').value = Math.max(0, Math.round((open - Number(box('tds').value) - Number(box('other_deduction').value)) * 100) / 100);
    };
    box('amount').addEventListener('input', () => { typed = true; });
    ['tds', 'other_deduction'].forEach((n) => box(n).addEventListener('input', settle));
    const names = ['TDS', 'GST TDS', 'TCS', ...(await api('settings.get')).taxes.map((t) => t.name)];
    taxes = taxDeductions(bill, open, [...new Set(names)], JSON.parse(pay?.deductions || 'null'), settle);
    body.append(taxes.element);
    if (pay?.deductions) settle();
  }
  body.append(billBreakdown(bill));
  modal(`${pay ? `Edit ${pay.pay_no} — ` : ''}${direction === 'IN' ? 'Money received' : 'Money paid'}`, body, async (v) => {
    const saved = await api('payments.save', { ...v, deductions: taxes?.read(), id: pay?.id, doc_id: doc.id, direction });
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
    ['Taxable', (r) => inr(r.taxable), 'n'], ['Tax', (r) => inr(r.tax), 'n'], ['Extra Charges', (r) => (r.charges ? inr(r.charges) : ''), 'n'],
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
      r.status === 'active' ? [h('button', { class: 'small', onclick: async () => {
        recordPayment(await api('documents.get', { id: r.doc_id }), VIEWS.payments, r);
      } }, 'Edit'), ' '] : null,
      r.status === 'active' ? h('button', { class: 'small danger', onclick: async () => {
        if (!(await confirmAction(`Cancel payment ${r.pay_no}?`, 'Cancel payment'))) return;
        await api('payments.cancel', { id: r.id });
        VIEWS.payments();
      } }, 'Cancel') : null, ' ', deleteButton(`payment ${r.pay_no}`, 'payments.delete', r.id, VIEWS.payments)], 'n']];

  const draw = () => holder.replaceChildren(history ? table(past, visible())
    : table(columns, visible(), (r) => editDocument(r.doc_type, { id: r.id }), sales ? 'Nothing is due from customers.' : 'Nothing is due to suppliers.'));
  draw();
  const excel = history ? excelButton('Payments', () => sheet('Payments', [['Number', 'pay_no'], ['Date', (r) => day(r.pay_date)],
    ['Type', (r) => (r.direction === 'IN' ? 'Received' : 'Paid')], ['Party', 'party_name'], ['Against', 'doc_no'], ['Mode', 'mode'],
    ['Transaction ID', 'txn_ref'], ['Amount', 'amount'], ['TDS', 'tds'], ['Other Deductions', 'other_deduction'], ['Status', 'status']], visible()))
    : excelButton(sales ? 'Receivables' : 'Payables', () => sheet(sales ? 'Receivables' : 'Payables', [['Number', 'doc_no'], ['Party', 'party_name'],
      ['Date', (r) => day(r.doc_date)], ['Due', (r) => day(r.due_date)], ['Taxable', 'taxable'], ['Tax', 'tax'], ['Extra Charges', 'charges'], ['Bill Amount', 'total'],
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
  onShow.reopen = () => statement(id, from, to);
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
  const journal = async (entry) => {
    const entries = entry ? await api('ledger.voucherLines', { id: entry.id }) : [{}, {}];
    const options = [['', '— ledger —'], ...ledgers.map((l) => [l.id, l.name])];
    const lines = h('div');
    const add = (e = {}) => lines.append(h('div', { class: 'grid jl', style: 'grid-template-columns:2fr 1fr 1fr;margin-bottom:6px' },
      field({ name: 'ledger_id', label: 'Ledger', type: 'select', options }, e.ledger_id),
      field({ name: 'dr', label: 'Debit', type: 'number' }, e.dr || ''), field({ name: 'cr', label: 'Credit', type: 'number' }, e.cr || '')));
    entries.forEach(add);
    const top = h('div', { class: 'grid' }, field({ name: 'voucher_date', label: 'Date', type: 'date' }, entry?.voucher_date || today()),
      field({ name: 'narration', label: 'Narration', cls: 'wide' }, entry?.narration));
    modal(entry ? `Edit ${entry.voucher_no}` : 'Journal entry (expenses, contra, etc.)', h('div', null, top, lines,
      h('button', { type: 'button', class: 'small', onclick: () => add() }, '+ Line')), async () => {
      await api('ledger.journal', { ...values(top), id: entry?.id, entries: [...lines.querySelectorAll('.jl')].map(values) });
      VIEWS.vouchers();
    });
  };
  show(h('div', { class: 'bar' }, h('h1', null, 'Vouchers'), excelButton('Vouchers', () => sheet('Vouchers', [['Date', (r) => day(r.voucher_date)],
    ['Voucher No', 'voucher_no'], ['Type', 'voucher_type'], ['Narration', 'narration'], ['Amount', 'amount']], rows)),
  h('button', { class: 'primary', onclick: () => journal() }, 'Journal Entry')),
    table([['Date', (r) => day(r.voucher_date)], ['Voucher No', 'voucher_no'], ['Type', 'voucher_type'], ['Narration', 'narration'],
      ['Amount', (r) => inr(r.amount), 'n'], ['', (r) => (r.source_type === 'MANUAL' ? [h('button', { class: 'small', onclick: () => journal(r) }, 'Edit'), ' ',
        h('button', { class: 'small danger', onclick: async () => {
          if (!(await confirmAction(`Delete journal ${r.voucher_no} permanently?`, 'Delete'))) return;
          await api('ledger.deleteJournal', { id: r.id });
          VIEWS.vouchers();
        } }, 'Delete')] : ''), 'n']], rows));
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
