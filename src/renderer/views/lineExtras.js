'use strict';
// Parts of the document editor: tax choices, extra charges and the free tables of a quotation.

// Choices of one kind of tax. A rate already on the document stays selectable even if removed from Settings.
function gstSelect(taxes, value, attrs) {
  const list = taxes.filter((t) => t.type === 'gst').map((t) => [String(t.rate), t.name, t.description]);
  if (value !== '' && value !== undefined && !list.some(([v]) => Number(v) === Number(value))) list.push([String(value), `GST ${value}%`]);
  const select = h('select', attrs, h('option', { value: '0' }, 'No tax'),
    list.filter(([v]) => Number(v) !== 0).map(([v, name, about]) => h('option', { value: v, title: about || null }, name)));
  select.value = String(Number(value) || 0);
  return select;
}

// The second, separate tax of a line: chosen by name.
function otherSelect(taxes, name, percent, attrs) {
  const list = taxes.filter((t) => t.type === 'other').map((t) => [t.name, t.rate]);
  if (name && !list.some(([n]) => n === name)) list.push([name, percent]);
  const select = h('select', attrs, h('option', { value: '' }, 'None'), list.map(([n, rate]) => h('option', { value: n, 'data-rate': rate }, n)));
  select.value = name || '';
  return select;
}
const rateOf = (select) => Number(select?.selectedOptions[0]?.dataset.rate) || 0;

// Extra charges such as freight or packing, each with or without GST.
function chargesEditor(taxes, charges, onChange) {
  const tbody = h('tbody');
  const add = (c = {}) => {
    const tr = h('tr', null,
      h('td', null, h('input', { 'data-c': 'description', value: c.description || '', 'aria-label': 'Charge description', placeholder: 'Freight, packing, loading…' })),
      h('td', { style: 'width:140px' }, h('input', { 'data-c': 'amount', type: 'number', step: 'any', value: c.amount ?? '', 'aria-label': 'Charge amount' })),
      h('td', { style: 'width:130px' }, gstSelect(taxes, c.tax_percent || 0, { 'data-c': 'tax_percent', 'aria-label': 'Charge tax' })),
      h('td', { style: 'width:36px' }, h('button', { type: 'button', class: 'small', title: 'Remove charge', onclick: () => { tr.remove(); onChange(); } }, '×')));
    tr.addEventListener('input', onChange);
    tr.addEventListener('change', onChange);
    tbody.append(tr);
  };
  charges.forEach(add);
  const read = () => [...tbody.children].map((tr) => Object.fromEntries([...tr.querySelectorAll('[data-c]')].map((el) => [el.dataset.c, el.value])));
  const element = h('div', { class: 'card' }, h('h3', null, 'Extra charges'),
    h('table', { class: 'lines' }, h('thead', null, h('tr', null, h('th', null, 'Description'), h('th', null, 'Amount'), h('th', null, 'Tax on it'), h('th'))), tbody),
    h('button', { type: 'button', class: 'small', style: 'margin-top:8px', onclick: () => { add(); onChange(); } }, '+ Add charge'));
  return { element, read };
}

// Free tables for a quotation, up to 10 rows by 5 columns. The first row prints as the heading.
function tablesEditor(tables) {
  const holder = h('div');
  const add = (data) => {
    const title = h('input', { value: data.title || '', placeholder: 'Table heading (optional)', 'aria-label': 'Table heading' });
    const grid = h('table', { class: 'lines free' }, h('tbody', null, data.rows.map((row, r) => h('tr', null,
      row.map((cell, c) => h('td', null, h('input', { value: cell, 'aria-label': `Row ${r + 1} column ${c + 1}` })))))));
    const box = h('div', { class: 'free-table' }, h('div', { class: 'bar' }, title,
      h('button', { type: 'button', class: 'small danger', onclick: () => box.remove() }, 'Remove table')), grid);
    title.style.width = '320px';
    box.read = () => ({ title: title.value, rows: [...grid.querySelectorAll('tr')].map((tr) => [...tr.querySelectorAll('input')].map((i) => i.value)) });
    holder.append(box);
  };
  tables.forEach(add);
  const size = (label, value, max) => h('input', { type: 'number', min: 1, max, value, 'aria-label': label, style: 'width:70px' });
  const rows = size('Table rows', 3, 10);
  const cols = size('Table columns', 3, 5);
  const element = h('div', { class: 'card' }, h('h3', null, 'Tables (printed on the quotation)'), holder,
    h('div', { class: 'bar' }, 'Rows (1–10)', rows, 'Columns (1–5)', cols, h('button', { type: 'button', class: 'small', onclick: () => {
      const r = Number(rows.value);
      const c = Number(cols.value);
      if (!(r >= 1 && r <= 10 && c >= 1 && c <= 5)) { toast('A table can have 1 to 10 rows and 1 to 5 columns', 'error'); return; }
      add({ rows: Array.from({ length: r }, () => Array(c).fill('')) });
    } }, '+ Add table')));
  return { element, read: () => [...holder.children].map((box) => box.read()) };
}
