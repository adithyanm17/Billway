'use strict';
// Purchase history of a part, and the material transaction register. Both filtered by a date range.

const yearStart = () => {
  const [y, m] = today().split('-').map(Number);
  return `${m >= 4 ? y : y - 1}-04-01`;
};
const historyState = { part_id: null, from: null, to: null };
const movementState = { part_id: null, from: null, to: null, type: '' };

// Type an item number (or pick from the list). Calls onPick with the part id, or null when cleared.
function partBox(parts, selected, onPick, placeholder) {
  const list = h('datalist', { id: 'history-parts' }, parts.map((p) => h('option', { value: p.part_no }, p.name)));
  const input = h('input', { list: 'history-parts', 'aria-label': 'Item', placeholder, style: 'width:260px',
    value: parts.find((p) => p.id === selected)?.part_no || '',
    onchange: () => {
      const code = input.value.trim().toUpperCase();
      const part = parts.find((p) => p.part_no === code);
      if (code && !part) { toast(`Item ${code} is not in the Items list`, 'error'); return; }
      onPick(part ? part.id : null);
    } });
  return [input, list];
}

// From and To boxes that keep the chosen range on the state and redraw.
function rangeInputs(state, redraw) {
  state.from ||= yearStart();
  state.to ||= today();
  const box = (key, label) => h('input', { type: 'date', 'aria-label': label, value: state[key], style: 'width:auto' });
  const from = box('from', 'From date');
  const to = box('to', 'To date');
  return ['From', from, 'To', to, h('button', { onclick: () => {
    if (!from.value || !to.value) { toast('Choose both dates', 'error'); return; }
    Object.assign(state, { from: from.value, to: to.value });
    redraw();
  } }, 'Show')];
}

function showPurchaseHistory(partId) {
  historyState.part_id = partId;
  if (location.hash === '#purchase-history') VIEWS['purchase-history']();
  else location.hash = '#purchase-history';
}

VIEWS['purchase-history'] = async () => {
  const parts = await api('masters.list', { kind: 'parts' });
  const redraw = () => VIEWS['purchase-history']();
  const dates = rangeInputs(historyState, redraw);
  const data = historyState.part_id
    ? await api('purchases.history', { part_id: historyState.part_id, from: historyState.from, to: historyState.to }) : null;
  const bar = h('div', { class: 'bar period' }, partBox(parts, historyState.part_id, (id) => { historyState.part_id = id; redraw(); }, 'Type or choose an item number'), dates);

  if (!data) {
    show(h('div', { class: 'bar' }, h('h1', null, 'Purchase History')), bar,
      h('p', { class: 'muted' }, 'Choose an item to see when it was bought, from whom, at what rate and how much.'));
    return;
  }
  const { part, summary: s } = data;
  const units = (v) => `${v} ${part.uom}`;
  const columns = [['Date', (r) => day(r.doc_date)], ['GR No', 'doc_no'], ['PO No', 'po_no'], ['Supplier', 'supplier'],
    ['Qty', (r) => `${r.qty} ${r.uom || ''}`, 'n'], ['Rate', (r) => inr(r.rate), 'n'], ['Disc %', 'discount_pct', 'n'], ['Value', (r) => inr(r.value), 'n']];
  const excel = excelButton(`Purchase history ${part.part_no}`, () => [
    sheet('Purchases', [['Date', (r) => day(r.doc_date)], ['GR No', 'doc_no'], ['PO No', 'po_no'], ['Supplier', 'supplier'], ['Qty', 'qty'],
      ['UoM', 'uom'], ['Rate', 'rate'], ['Disc %', 'discount_pct'], ['Value before GST', 'value']], data.rows),
    sheet('By month', [['Month', (r) => monthName(r.month)], ['Qty', 'qty'], ['Value', 'value']], data.months),
    sheet('By supplier', [['Supplier', 'name'], ['Qty', 'qty'], ['Value', 'value']], data.suppliers)]);
  const chart = (title, key, format) => h('div', { class: 'card' }, h('h3', null, title),
    monthChart(title, data.months.map((m) => ({ month: m.month, value: m[key] })),
      data.months.reduce((t, m) => t + m[key], 0) / (data.months.length || 1), format));

  show(h('div', { class: 'bar' }, h('h1', null, `Purchase History — ${part.part_no}`), excel), bar,
    h('p', { class: 'muted' }, `${part.name}. Goods received from suppliers; values are before GST.`),
    h('div', { class: 'tiles' },
      tile('Quantity purchased', units(s.qty), s.returned ? `${units(s.returned)} returned to suppliers` : `${s.bills} receipt lines`),
      tile('Purchase value', rupees(s.value)),
      tile('Average rate', rupees(s.average_rate), s.bills ? `Lowest ${rupees(s.lowest_rate)}, highest ${rupees(s.highest_rate)}` : null),
      tile('Last rate', rupees(s.last_rate), s.bills ? `${s.last_supplier}, ${day(s.last_date)}` : 'Nothing bought in this range')),
    h('div', { class: 'two' }, chart('Value per month', 'value'), chart(`Quantity per month (${part.uom})`, 'qty', units)),
    h('div', { class: 'two' },
      ranking('Value by supplier', data.suppliers.map((x) => ({ name: x.name, value: x.value })), 'No purchases in this range.'),
      h('div', { class: 'card' }, h('h3', null, 'Quantity by supplier'),
        table([['Supplier', 'name'], ['Qty', (r) => units(r.qty), 'n'], ['Value', (r) => inr(r.value), 'n']], data.suppliers, null, 'No purchases in this range.'))),
    h('div', { class: 'card' }, h('h3', null, 'Purchases'),
      table(columns, data.rows, (r) => editDocument('GR', { id: r.doc_id }), 'No purchases in this range.')));
};

const MOVE_FILTERS = [['', 'All transactions'], ['in', 'In'], ['out', 'Out'], ['receipts', 'Goods receipts'], ['invoiced', 'Invoiced'],
  ['challans', 'Delivery challans'], ['returns', 'Returns'], ['scrap', 'Scrap'], ['adjustments', 'Opening / corrections']];

VIEWS.movements = async () => {
  const parts = (await api('masters.list', { kind: 'parts' })).filter((p) => p.track_stock);
  const redraw = () => VIEWS.movements();
  const dates = rangeInputs(movementState, redraw);
  const data = await api('stock.transactions', movementState);
  let query = '';
  const holder = h('div');
  const visible = () => data.rows.filter((r) => matches(r, query));
  const amount = (v) => (v ? String(v) : '');
  const draw = () => holder.replaceChildren(table([['Date', (r) => day(r.date)], ['Item No', 'part_no'], ['Transaction', 'type'],
    ['Document', 'doc_no'], ['Customer / Supplier', 'party'], ['In', (r) => amount(r.in), 'n'], ['Out', (r) => amount(r.out), 'n'],
    ['Billed only', (r) => amount(r.billed), 'n'], ['Balance', (r) => (r.balance === null ? '' : `${r.balance} ${r.uom}`), 'n'], ['Remarks', 'note']],
  visible(), (r) => (r.doc_id ? editDocument(r.doc_type, { id: r.doc_id }) : null), 'No transactions in this range.'));
  draw();

  const type = h('select', { 'aria-label': 'Transaction type', style: 'width:auto', onchange: (e) => { movementState.type = e.target.value; redraw(); } },
    MOVE_FILTERS.map(([v, t]) => h('option', { value: v }, t)));
  type.value = movementState.type;
  const excel = excelButton('Material transactions', () => sheet('Transactions', [['Date', (r) => day(r.date)], ['Item No', 'part_no'],
    ['Item Name', 'part_name'], ['Transaction', 'type'], ['Document', 'doc_no'], ['Customer / Supplier', 'party'], ['In', 'in'], ['Out', 'out'],
    ['Billed only', 'billed'], ['Balance', 'balance'], ['UoM', 'uom'], ['Remarks', 'note']], visible()));
  const s = data.summary;
  show(h('div', { class: 'bar' }, h('h1', null, 'Material Transactions'), searchBox((q) => { query = q; draw(); }), excel),
    h('div', { class: 'bar period' }, partBox(parts, movementState.part_id, (id) => { movementState.part_id = id; redraw(); }, 'All items — type an item number'), dates, type),
    s ? h('div', { class: 'tiles' }, tile('Opening', String(s.opening), `Before ${day(movementState.from)}`), tile('In', String(s.in)),
      tile('Out', String(s.out)), tile('Closing', String(s.closing), `On ${day(movementState.to)}`)) : [],
    h('p', { class: 'muted' }, 'Balance is each item\'s stock after that transaction. "Billed only" rows are invoices for goods that had already left on a challan. Click a row to open its document.'),
    holder);
};
