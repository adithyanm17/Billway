'use strict';
// Small DOM helpers shared by all screens. Text is always set as text, never as HTML.

const $main = document.getElementById('main');

function h(tag, attrs, ...children) {
  const el = document.createElement(tag);
  Object.entries(attrs || {}).forEach(([k, v]) => {
    if (v === null || v === undefined || v === false) return;
    if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
    else if (k === 'class') el.className = v;
    else if (k === 'value' || k === 'checked' || k === 'disabled') el[k] = v;
    else el.setAttribute(k, v === true ? '' : v);
  });
  children.flat(Infinity).forEach((c) => {
    if (c !== null && c !== undefined && c !== false) el.append(c instanceof Node ? c : String(c));
  });
  return el;
}

let toastTimer;
function toast(message, type = 'ok') {
  const el = document.getElementById('toast');
  el.textContent = message;
  el.className = type;
  el.popover = 'manual';
  if (el.matches(':popover-open')) el.hidePopover();
  el.showPopover(); // above any open dialog
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { el.hidePopover(); el.className = ''; }, type === 'error' ? 7000 : 2500);
}

async function api(name, args) {
  const res = await window.bridge.call(name, args);
  if (!res.ok) {
    toast(res.error, 'error');
    throw Object.assign(new Error(res.error), { shown: true });
  }
  return res.data;
}

// The message is already on screen, so a refused action is not also an uncaught error.
window.addEventListener('unhandledrejection', (e) => { if (e.reason?.shown) e.preventDefault(); });

const inr = (n) => Number(n || 0).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const day = (iso) => (iso ? iso.split('-').reverse().join('-') : '');
const today = () => new Date(Date.now() - new Date().getTimezoneOffset() * 60000).toISOString().slice(0, 10);

// field: {name, label, type, options:[[value,text]], cls, list}
function field(f, value) {
  let input;
  if (f.type === 'select') {
    input = h('select', { name: f.name }, f.options.map(([v, t]) => h('option', { value: v }, t)));
    input.value = value ?? f.options[0]?.[0] ?? '';
  } else if (f.type === 'textarea') {
    input = h('textarea', { name: f.name, value: value ?? '' });
  } else if (f.type === 'checkbox') {
    return h('label', { class: `check ${f.cls || ''}` },
      h('input', { type: 'checkbox', name: f.name, checked: value === undefined ? f.default !== false : !!value }), f.label);
  } else {
    input = h('input', { type: f.type || 'text', name: f.name, value: value ?? '', step: f.type === 'number' ? 'any' : null, list: f.list });
  }
  if (f.disabled) input.disabled = true;
  return h('label', { class: f.cls }, f.label, input);
}

const values = (root) => {
  const out = {};
  root.querySelectorAll('[name]').forEach((el) => { out[el.name] = el.type === 'checkbox' ? el.checked : el.value; });
  return out;
};

// columns: [label, key or function, cssClass]
function table(columns, rows, onClick, emptyText = 'Nothing here yet.') {
  return h('table', null,
    h('thead', null, h('tr', null, columns.map(([label, , cls]) => h('th', { class: cls }, label)))),
    h('tbody', null, rows.length
      ? rows.map((r) => h('tr', { class: onClick ? 'click' : null, onclick: onClick ? () => onClick(r) : null },
        columns.map(([, key, cls]) => h('td', { class: cls }, typeof key === 'function' ? key(r) : r[key]))))
      : h('tr', null, h('td', { colspan: columns.length, class: 'muted' }, emptyText))));
}

function searchBox(onInput) {
  return h('input', { type: 'search', placeholder: 'Search…', style: 'width:220px', oninput: (e) => onInput(e.target.value.toLowerCase()) });
}
const matches = (row, q) => !q || Object.values(row).join(' ').toLowerCase().includes(q);

// Download as Excel. build() returns one sheet or a list of sheets: {name, columns, rows}.
async function saveExcel(name, build) {
  const file = await api('native.excel', { name, sheets: [await build()].flat() });
  if (file) toast(`Saved ${file}`);
}
const excelButton = (name, build, cls) => h('button', { type: 'button', class: cls, onclick: (e) => { e.stopPropagation(); saveExcel(name, build); } }, 'Excel');

// fields: [[heading, key or function]] applied to records.
const sheet = (name, fields, records) => ({
  name,
  columns: fields.map(([label]) => label),
  rows: records.map((r) => fields.map(([, key]) => (typeof key === 'function' ? key(r) : r[key]) ?? '')),
});

// Modal form. onSave receives the values; throwing keeps the dialog open.
function modal(title, body, onSave, saveLabel = 'Save') {
  const dlg = h('dialog', null);
  const close = () => { dlg.close(); dlg.remove(); };
  const form = h('form', {
    onsubmit: async (e) => {
      e.preventDefault();
      const btn = form.querySelector('button.primary');
      btn.disabled = true;
      try { await onSave(values(form)); close(); } catch { btn.disabled = false; }
    },
  }, h('h3', null, title), body,
  h('div', { class: 'actions' },
    h('button', { type: 'button', onclick: close }, onSave ? 'Cancel' : 'Close'),
    onSave ? h('button', { class: 'primary', type: 'submit' }, saveLabel) : null));
  dlg.append(form);
  dlg.addEventListener('cancel', (e) => { e.preventDefault(); close(); });
  document.body.append(dlg);
  dlg.showModal();
  return dlg;
}

// Ask before doing something that cannot be undone from the screen.
const confirmAction = (message, label = 'Yes') => new Promise((resolve) => {
  const dlg = modal('Please confirm', h('p', null, message), async () => resolve(true), label);
  dlg.addEventListener('close', () => resolve(false));
});

// Documents whose seal and signature can be chosen one by one.
const MARKABLE = ['QUOTE', 'PO', 'INVOICE', 'PI', 'DC', 'SDC'];

// Tick boxes for the preview of one such document; onChange redraws it.
async function markBoxes(args, onChange) {
  if (!['doc', 'ack'].includes(args.kind)) return null;
  const doc = await api('documents.get', { id: args.id });
  if (args.kind === 'doc' && !MARKABLE.includes(doc.doc_type)) return null;
  const { images, options } = await api('settings.get');
  const boxes = [['seal', 'Seal'], ['signature', 'Signature']].map(([key, label]) => h('label', { class: 'check' },
    h('input', { type: 'checkbox', name: `mark_${key}`, disabled: !images[key],
      checked: !!images[key] && !!(doc[`mark_${key}`] ?? options[`print_${key}`]) }),
    images[key] ? label : `${label} (upload in Settings)`));
  const wrap = h('div', { class: 'marks' }, boxes);
  wrap.addEventListener('change', async () => {
    const ticked = (key) => {
      const box = wrap.querySelector(`[name="mark_${key}"]`);
      // A box that cannot be ticked yet keeps whatever the document already had.
      return box.disabled ? doc[`mark_${key}`] ?? options[`print_${key}`] : box.checked;
    };
    await api('documents.setMarks', { id: doc.id, seal: ticked('seal'), signature: ticked('signature') });
    await onChange();
  });
  return wrap;
}

async function preview(args) {
  const { html } = await api('print.build', args);
  const frame = h('iframe', { sandbox: '', srcdoc: html, title: 'Document' });
  const marks = await markBoxes(args, async () => { frame.srcdoc = (await api('print.build', args)).html; });
  const dlg = h('dialog', { class: 'preview' });
  const close = () => { dlg.close(); dlg.remove(); };
  dlg.append(
    h('div', { class: 'bar' }, h('h1', null, 'Print preview'), marks,
      h('button', { class: 'primary', onclick: () => api('native.print', args) }, 'Print'),
      h('button', { onclick: async () => { const file = await api('native.pdf', args); if (file) toast(`Saved ${file}`); } }, 'Save as PDF'),
      h('button', { onclick: close }, 'Close')),
    frame,
  );
  dlg.addEventListener('cancel', (e) => { e.preventDefault(); close(); });
  document.body.append(dlg);
  dlg.showModal();
}

const badge = (text) => {
  const cls = /^(Paid|Completed|Ordered)$/.test(text) ? 'good' : /Unpaid|Cancelled|Refund/.test(text) ? 'bad' : '';
  return h('span', { class: `badge ${cls}` }, text);
};

const VIEWS = {};
function show(...nodes) {
  $main.replaceChildren(...nodes.flat());
  $main.scrollTop = 0;
}
