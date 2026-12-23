'use strict';
// Management dashboard. Money owed and pending work are as of today; the period filter drives the rest.

const PERIODS = [['this-month', 'This month'], ['last-month', 'Last month'], ['3-months', 'Last 3 months'], ['6-months', 'Last 6 months'],
  ['this-year', 'This financial year'], ['last-year', 'Last financial year'], ['2-years', 'Last 2 years'], ['custom', 'Custom range']];
const dashboardState = { period: 'this-year', from: null, to: null };

const rupees = (v) => `₹ ${inr(v)}`;
// Short Indian form for chart axes: thousand, lakh, crore.
function shortAmount(v) {
  const [size, unit] = v >= 1e7 ? [1e7, 'Cr'] : v >= 1e5 ? [1e5, 'L'] : v >= 1e3 ? [1e3, 'K'] : [1, ''];
  return `${Math.round((v / size) * 10) / 10}${unit}`;
}
const monthName = (key) => new Date(`${key}-01T00:00:00Z`).toLocaleString('en-IN', { month: 'short', year: '2-digit', timeZone: 'UTC' });

function svg(tag, attrs, ...children) {
  const el = document.createElementNS('http://www.w3.org/2000/svg', tag);
  Object.entries(attrs || {}).forEach(([k, v]) => el.setAttribute(k, v));
  el.append(...children);
  return el;
}

// One bar per month with a dashed average line. Hovering a month shows its exact figure.
function monthChart(label, data, average, format = rupees, W = 600, total = null) {
  const [H, left, bottom, top] = [230, 52, 24, 16];
  // A total, where asked for, stands as one more bar after the months.
  const bars = total === null ? data : [...data, { total: true, value: total }];
  const highest = Math.max(1, ...bars.map((d) => d.value));
  const unit = 10 ** Math.floor(Math.log10(highest));
  const max = [1, 2, 2.5, 5, 10].map((m) => m * unit).find((m) => m >= highest);
  const y = (v) => top + (H - top - bottom) * (1 - v / max);
  const step = (W - left - 8) / bars.length;
  const width = Math.max(2, Math.min(W > 600 ? 46 : 34, step * 0.6));
  const every = Math.ceil(bars.length / 8);
  const root = svg('svg', { viewBox: `0 0 ${W} ${H}`, class: 'chart', role: 'img', 'aria-label': `${label} per month` });

  [0, 0.25, 0.5, 0.75, 1].forEach((f) => {
    root.append(svg('line', { x1: left, x2: W - 8, y1: y(max * f), y2: y(max * f), class: f ? 'grid-line' : 'axis' }),
      svg('text', { x: left - 6, y: y(max * f) + 4, 'text-anchor': 'end' }, shortAmount(max * f)));
  });
  bars.forEach((d, i) => {
    const name = d.total ? 'Total' : monthName(d.month);
    const x = left + step * i + (step - width) / 2;
    const base = y(0);
    const tip = y(d.value);
    const round = Math.min(4, width / 2, base - tip);
    const group = svg('g', { class: d.total ? 'bar-mark total' : 'bar-mark' }, svg('title', {}, `${name}: ${format(d.value)}`),
      svg('rect', { x: left + step * i, y: top, width: step, height: H - top - bottom, fill: 'transparent' }));
    if (d.value > 0) {
      group.append(svg('path', { class: 'mark', style: `animation-delay:${i * 70}ms`, d: `M${x} ${base}V${tip + round}Q${x} ${tip} ${x + round} ${tip}H${x + width - round}Q${x + width} ${tip} ${x + width} ${tip + round}V${base}Z` }));
      if (d.total || data.length <= 6) group.append(svg('text', { x: x + width / 2, y: tip - 4, 'text-anchor': 'middle', class: 'value' }, shortAmount(d.value)));
    }
    if (d.total || i % every === 0) group.append(svg('text', { x: x + width / 2, y: H - 6, 'text-anchor': 'middle' }, name));
    root.append(group);
  });
  if (average > 0 && data.length > 1) {
    root.append(svg('line', { x1: left, x2: W - 8, y1: y(average), y2: y(average), class: 'average' }, svg('title', {}, `Average per month: ${format(Math.round(average * 100) / 100)}`)),
      svg('text', { x: left + 4, y: y(average) - 4, class: 'value' }, `Average ${shortAmount(average)}`));
  }
  return root;
}

const tile = (label, value, note, opts = {}) => h(opts.go ? 'button' : 'div', {
  class: `tile ${opts.tone || ''}`, type: opts.go ? 'button' : null, onclick: opts.go ? () => { location.hash = `#${opts.go}`; } : null,
}, h('span', { class: 'muted' }, label), h('b', null, value), note ? h('small', { class: opts.noteTone || 'muted' }, note) : null);

const section = (title, note, ...content) => [h('h2', { class: 'section' }, title, note ? h('small', { class: 'muted' }, ` ${note}`) : null), ...content];

const change = (pct) => (pct === null ? 'No earlier figure to compare'
  : `${pct >= 0 ? '▲' : '▼'} ${Math.abs(pct)}% against the period before`);

function trendCard(title, t, previousName, moneyLabel, moneyValue) {
  return h('div', { class: 'card trend' }, h('h3', null, title),
    h('div', { class: 'tiles compact' },
      tile('Total', rupees(t.total), `${t.count} bills`),
      tile('Average per month', rupees(t.average)),
      tile(`Last month (${previousName})`, rupees(t.last_month)),
      tile(moneyLabel, rupees(moneyValue))),
    monthChart(title, t.months, t.average, rupees, 1200, t.total),
    h('details', null, h('summary', null, 'Show figures'),
      table([['Month', (r) => monthName(r.month)], ['Amount', (r) => inr(r.value), 'n']], t.months),
      excelButton(title, () => sheet(title, [['Month', (r) => monthName(r.month)], ['Amount', 'value']], t.months), 'small')));
}

// Figures climb from zero to their value, keeping the way they are written.
function countUp(root, duration = 1400) {
  if (matchMedia('(prefers-reduced-motion: reduce)').matches) return;
  root.querySelectorAll('.tile b, .rank .amount').forEach((el) => {
    const final = el.textContent;
    const found = final.match(/\d[\d,]*(\.\d+)?/);
    const target = found ? Number(found[0].replace(/,/g, '')) : 0;
    if (!target) return;
    const digits = found[1] ? found[1].length - 1 : 0;
    const written = (v) => final.replace(found[0], v.toLocaleString('en-IN', { minimumFractionDigits: digits, maximumFractionDigits: digits }));
    let start = null;
    const frame = (now) => {
      start ??= now;
      const t = Math.min(1, (now - start) / duration);
      el.textContent = t < 1 ? written(target * (1 - (1 - t) ** 3)) : final;
      if (t < 1) requestAnimationFrame(frame);
    };
    el.textContent = written(0);
    requestAnimationFrame(frame);
  });
}

// Name, amount and a bar showing its share of the largest.
function ranking(title, rows, empty) {
  const max = Math.max(1, ...rows.map((r) => r.value));
  return h('div', { class: 'card' }, h('h3', null, title),
    rows.some((r) => r.value > 0)
      ? rows.map((r) => h('div', { class: 'rank', title: `${r.name}: ${rupees(r.value)}` },
        h('span', { class: 'name' }, r.name), h('span', { class: 'amount' }, inr(r.value)),
        h('span', { class: 'track' }, h('span', { style: `width:${(r.value / max) * 100}%` }))))
      : h('p', { class: 'muted' }, empty));
}

VIEWS.dashboard = async () => {
  const d = await api('dashboard', dashboardState);
  const previousName = monthName(new Date(Date.UTC(Number(d.today_date.slice(0, 4)), Number(d.today_date.slice(5, 7)) - 2, 1)).toISOString().slice(0, 7));
  const periodName = PERIODS.find(([v]) => v === dashboardState.period)[1];
  const span = `${day(d.range.from)} to ${day(d.range.to)}`;

  const filter = h('select', { 'aria-label': 'Period', style: 'width:auto', onchange: (e) => {
    dashboardState.period = e.target.value;
    if (e.target.value === 'custom') Object.assign(dashboardState, { from: d.range.from, to: d.range.to });
    VIEWS.dashboard();
  } }, PERIODS.map(([v, t]) => h('option', { value: v }, t)));
  filter.value = dashboardState.period;
  const custom = dashboardState.period === 'custom' ? [
    h('input', { type: 'date', 'aria-label': 'Dashboard from', value: d.range.from, style: 'width:auto' }),
    h('input', { type: 'date', 'aria-label': 'Dashboard to', value: d.range.to, style: 'width:auto' }),
    h('button', { onclick: () => {
      const [from, to] = ['Dashboard from', 'Dashboard to'].map((n) => document.querySelector(`[aria-label="${n}"]`).value);
      Object.assign(dashboardState, { from, to });
      VIEWS.dashboard();
    } }, 'Apply'),
  ] : [];

  show(h('div', { class: 'bar' }, h('h1', null, 'Overview'), filter, custom, h('span', { class: 'muted' }, span)),
    d.needs_setup ? h('div', { class: 'card' }, 'Start by entering your company details, logo, seal and signature in ',
      h('a', { href: '#settings' }, 'Settings'), '.') : [],

    trendCard('Sales per month', d.sales, previousName, 'Received', d.collected),
    trendCard('Purchases per month', d.purchases, previousName, 'Paid to suppliers', d.paid_out),

    section('Money position', `as of ${day(d.today_date)}`, h('div', { class: 'tiles' },
      tile('Total receivable', rupees(d.receivable.total), `Overdue ${rupees(d.receivable.overdue)} on ${d.receivable.overdue_count} invoices${d.receivable.advances ? `. Unused advances ${rupees(d.receivable.advances)}` : ''}`,
        { go: 'invoices', noteTone: d.receivable.overdue > 0 ? 'warn' : 'muted' }),
      tile('Total payable', rupees(d.payable.total), `Overdue ${rupees(d.payable.overdue)} on ${d.payable.overdue_count} bills${d.payable.advances ? `. Unused advances ${rupees(d.payable.advances)}` : ''}`,
        { go: 'receipts', noteTone: d.payable.overdue > 0 ? 'warn' : 'muted' }),
      tile('Cash and bank', rupees(d.cash_bank), 'As per ledgers', { go: 'ledgers' }),
      tile('Stock value', rupees(d.stock_value), 'At average cost', { go: 'stock' }))),

    section('Invoiced', null, h('div', { class: 'tiles' },
      tile('Today', rupees(d.invoiced.today)), tile('Yesterday', rupees(d.invoiced.yesterday)),
      tile('This week', rupees(d.invoiced.week), 'From Monday'), tile('This month', rupees(d.invoiced.month)))),

    section('Needs attention', 'open now', h('div', { class: 'tiles' },
      tile('Order value pending to invoice', rupees(d.to_invoice.value), `${d.to_invoice.count} open orders`, { go: 'orders' }),
      tile('Pending purchase orders', String(d.pending_pos), 'Material not fully received', { go: 'purchase-orders' }),
      tile('Returnable challans out', String(d.returnable.count), `${d.returnable.overdue} past expected return`,
        { go: 'challans', noteTone: d.returnable.overdue ? 'warn' : 'muted' }),
      tile('Low stock items', String(d.low_stock.length), 'At or below the alert level', { go: 'stock', tone: d.low_stock.length ? 'alert' : '' }))),

    section('Performance', periodName.toLowerCase(), h('div', { class: 'tiles' },
      tile('Sales invoiced', rupees(d.sales.total), change(d.sales.change_pct)),
      tile('Orders received', String(d.orders.count), `Worth ${rupees(d.orders.value)}`),
      tile('Received from customers', rupees(d.collected)),
      tile('Sales less purchases', rupees(d.sales.total - d.purchases.total), 'Billed values, not profit; see Profit and Loss'))),
    h('div', { class: 'two' },
      ranking(`Top customers (${periodName.toLowerCase()})`, d.top_customers, 'No invoices in this period.'),
      ranking(`Top items (${periodName.toLowerCase()})`, d.top_items, 'No invoices in this period.')),
    h('div', { class: 'two' },
      ranking('Receivables by age (today)', d.ageing, 'Nothing is owed.'),
      h('div', { class: 'card' }, h('h3', null, 'Largest overdue invoices'),
        table([['Invoice', 'doc_no'], ['Customer', 'party_name'], ['Due', (r) => day(r.due_date)], ['Balance', (r) => inr(r.balance), 'n']],
          d.overdue_invoices, (r) => editDocument('INVOICE', { id: r.id }), 'Nothing is overdue.'))),
    h('div', { class: 'card' }, h('h3', null, 'Low stock'),
      table([['Item No', 'part_no'], ['Name', 'name'], ['In stock', 'on_hand', 'n'], ['Alert at', 'safety_stock', 'n']], d.low_stock)));
  countUp($main);
};
