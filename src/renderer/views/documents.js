'use strict';

const DOC_UI = {
  ENQ: { route: 'enquiries', title: 'Enquiries', one: 'Enquiry', party: 'customer', rate: 'sale_rate', ref: "Customer's Enquiry Ref", due: 'Reply By',
    noPrice: true, closeWord: 'closed', next: [['QUOTE', 'Create Quotation']] },
  QUOTE: { route: 'quotes', title: 'Quotations', one: 'Quotation', party: 'customer', rate: 'sale_rate', ref: 'Enquiry Ref', due: 'Valid Until',
    next: [['ORDER', 'Convert to Order'], ['PI', 'Proforma Invoice']] },
  ORDER: { route: 'orders', title: 'Sales Orders', one: 'Sales Order', party: 'customer', rate: 'sale_rate', ref: 'Customer PO No', due: 'Requested Date',
    next: [['DC', 'Create Delivery Challan'], ['INVOICE', 'Create Invoice'], ['PI', 'Proforma Invoice']] },
  PI: { route: 'proforma', title: 'Proforma Invoices', one: 'Proforma Invoice', party: 'customer', rate: 'sale_rate', ref: "Buyer's PO No", due: 'Valid Until',
    next: [['INVOICE', 'Create Invoice']] },
  INVOICE: { route: 'invoices', title: 'Invoices', one: 'Invoice', party: 'customer', rate: 'sale_rate', ref: "Buyer's PO No", due: 'Due Date',
    next: [['CN', 'Credit Note'], ['DN', 'Debit Note']], money: true },
  PO: { route: 'purchase-orders', title: 'Purchase Orders', one: 'Purchase Order', party: 'supplier', rate: 'purchase_rate', ref: "Supplier's Quote Ref", due: 'Due Date',
    next: [['GR', 'Receive Goods']] },
  GR: { route: 'receipts', title: 'Goods Receipts', one: 'Goods Receipt', party: 'supplier', rate: 'purchase_rate', ref: 'Supplier Invoice No', due: 'Payment Due',
    next: [['SDN', 'Debit Note']], money: true },
  DC: { route: 'challans', title: 'Delivery Challans', one: 'Delivery Challan', party: 'customer', rate: 'sale_rate', ref: "Buyer's PO No",
    next: [['INVOICE', 'Create Invoice']] },
  SDC: { route: 'challans', title: 'Delivery Challans', one: 'Delivery Challan', party: 'supplier', rate: 'purchase_rate', ref: 'Reference' },
  CGR: { route: 'receipts', title: 'Goods Receipts', one: 'Goods Receipt', party: 'customer', rate: 'sale_rate', ref: "Customer's Ref No" },
  CN: { route: 'credit-notes', title: 'Credit Notes', one: 'Credit Note', party: 'customer', rate: 'sale_rate', ref: 'Reference', returns: 'Goods returned by customer (add back to stock)' },
  DN: { route: 'debit-notes', title: 'Debit Notes (Customer)', one: 'Debit Note', party: 'customer', rate: 'sale_rate', ref: 'Reference' },
  SDN: { route: 'supplier-debit-notes', title: 'Debit Notes (Supplier)', one: 'Supplier Debit Note', party: 'supplier', rate: 'purchase_rate', ref: "Supplier's Credit Note No", returns: 'Goods returned to supplier (remove from stock)' },
};
const NOTE_TYPES = ['CN', 'DN', 'SDN'];
const HAS_STATUS = ['ORDER', 'PO'];
// What each document that can be closed by hand is called while it is still open.
const OPEN_STATE = { ORDER: 'Pending', PO: 'Pending', ENQ: 'Open' };
const CLOSABLE = Object.keys(OPEN_STATE);
// Screens that serve both suppliers and customers: one list, one document type for each.
const PARTY_TYPES = { GR: ['GR', 'CGR'], DC: ['DC', 'SDC'] };
const listOf = (type) => Object.keys(PARTY_TYPES).find((k) => PARTY_TYPES[k].includes(type)) || type;
const FILTERS = { ENQ: ['Open', 'Quoted', 'Closed', 'Cancelled'], ORDER: ['Pending', 'Completed', 'Cancelled'], PO: ['Pending', 'Completed', 'Cancelled'],
  DC: ['Pending return', 'Returned', 'Not invoiced', 'Invoiced', 'Delivered', 'Cancelled'] };
// Files kept against these documents.
const FILE_PANELS = { ENQ: 'Customer enquiry', ORDER: 'Customer PO', PO: "Supplier's quote" };
// Screens where open items can be picked from earlier documents, several at a time.
const PICKERS = {
  GR: { method: 'documents.pendingPOs', title: 'Purchase orders', word: 'PO', partyWord: 'supplier',
    none: 'This supplier has no pending PO. Add items below as a normal receipt.' },
  INVOICE: { method: 'documents.pendingOrders', title: 'Pick from orders and challans', word: 'order or challan', partyWord: 'customer',
    none: 'This customer has nothing pending to invoice. Add items below for a direct invoice.' },
};

async function setClosed(doc, closed, done) {
  const word = DOC_UI[doc.doc_type].closeWord || 'completed';
  if (closed && !(await confirmAction(`Mark ${doc.doc_no} ${word}? ${doc.doc_type === 'ENQ' ? 'It will no longer count as open.' : 'Anything still pending will no longer be expected.'}`, `Mark ${word}`))) return;
  await api('documents.close', { id: doc.id, closed });
  toast(`${doc.doc_no} ${closed ? `marked ${word}` : 'reopened'}`);
  done();
}

async function cancelDocument(doc, done) {
  if (!(await confirmAction(`Cancel ${doc.doc_no}? It stays on record but no longer counts.`, 'Cancel document'))) return;
  await api('documents.cancel', { id: doc.id });
  done();
}

// Row buttons for orders and purchase orders.
function statusActions(row, done) {
  if (row.status !== 'active') return '';
  const button = (label, onclick, cls = 'small') => h('button', { class: cls, onclick: (e) => { e.stopPropagation(); onclick(); } }, label);
  const open = row.progress === OPEN_STATE[row.doc_type];
  const word = DOC_UI[row.doc_type].closeWord || 'completed';
  return [
    // Straight from the list: the acknowledgement, an advance and the invoice of an order, the quotation of an enquiry.
    open && row.doc_type === 'ORDER' ? [button('Acknowledgement', () => preview({ kind: 'ack', id: row.id })), ' ',
      button('Advance', () => newAdvance('IN', { party_id: row.customer_id, ref_doc_id: row.id }, done)), ' ',
      button('Invoice', () => editDocument('INVOICE', { from: row.id })), ' '] : null,
    open && row.doc_type === 'ENQ' ? [button('Create Quotation', () => editDocument('QUOTE', { from: row.id })), ' '] : null,
    row.closed ? button('Reopen', () => setClosed(row, false, done)) : open ? button(`Mark ${word}`, () => setClosed(row, true, done)) : null,
    ' ', button('Cancel', () => cancelDocument(row, done), 'small danger'),
  ];
}

// Choose or type earlier documents of one party; their pending items are loaded into the list.
function sourcePicker(cfg, { partyInput, except, linked, onAdd, onRemove }) {
  const chosen = new Set(linked);
  let pending = [];
  const list = h('div', { class: 'po-list' });
  const typed = h('input', { placeholder: `Type a ${cfg.word} number and press Enter`, 'aria-label': 'Source number', list: 'po-numbers', style: 'width:300px' });
  const numbers = h('datalist', { id: 'po-numbers' });

  const draw = () => {
    const party = Number(partyInput.value) || null;
    const shown = pending.filter((po) => !party || po.party_id === party);
    numbers.replaceChildren(...shown.map((po) => h('option', { value: po.doc_no }, po.party_name)));
    list.replaceChildren(...(!party ? [h('span', { class: 'muted' }, `Choose the ${cfg.partyWord} to see what is pending, or type a ${cfg.word} number.`)]
      : !shown.length ? [h('span', { class: 'muted' }, cfg.none)]
        : shown.map((po) => h('label', { class: 'check' },
          h('input', { type: 'checkbox', 'data-po': po.doc_no, checked: chosen.has(po.doc_no), onchange: (e) => (e.target.checked ? add(po) : remove(po.doc_no)) }),
          `${po.doc_no} (${day(po.doc_date)}, ${po.lines.length} item${po.lines.length > 1 ? 's' : ''} pending)`))));
  };
  const add = (po) => {
    if (String(po.party_id) !== partyInput.value) {
      partyInput.value = String(po.party_id);
      partyInput.dispatchEvent(new Event('change'));
    }
    if (!chosen.has(po.doc_no)) { chosen.add(po.doc_no); onAdd(po.lines, po); }
    draw();
  };
  const remove = (number) => { chosen.delete(number); onRemove(number); draw(); };

  typed.addEventListener('keydown', (e) => {
    if (e.key !== 'Enter') return;
    e.preventDefault();
    const po = pending.find((p) => p.doc_no.toLowerCase() === typed.value.trim().toLowerCase());
    const party = Number(partyInput.value) || null;
    if (!po) toast(`No pending ${cfg.word} with number ${typed.value.trim()}`, 'error');
    else if (party && po.party_id !== party && chosen.size) toast(`${po.doc_no} belongs to ${po.party_name}`, 'error');
    else { typed.value = ''; add(po); }
  });
  partyInput.addEventListener('change', () => {
    // Another party's documents cannot stay on this one.
    [...chosen].forEach((number) => {
      const po = pending.find((p) => p.doc_no === number);
      if (po && String(po.party_id) !== partyInput.value) remove(number);
    });
    draw();
  });
  api(cfg.method, { except }).then((rows) => { pending = rows; draw(); });
  return h('div', { class: 'card' }, h('h3', null, cfg.title), typed, numbers, list);
}

function recordReturn(doc, done) {
  const open = doc.lines.filter((l) => l.pending > 0);
  const body = h('div', { class: 'grid' },
    field({ name: 'return_date', label: 'Date received back', type: 'date' }, today()),
    field({ name: 'note', label: 'Remarks', cls: 'wide' }),
    open.map((l) => field({ name: `line_${l.id}`, label: `${l.part_no || l.description} (${l.pending} ${l.uom || ''} still out)`, type: 'number', cls: 'full' }, l.pending)));
  modal(`Goods returned — ${doc.doc_no}`, body, async (v) => {
    await api('documents.returnGoods', { id: doc.id, return_date: v.return_date, note: v.note,
      lines: open.map((l) => ({ line_id: l.id, qty: v[`line_${l.id}`] || 0 })) });
    toast('Return recorded and added to stock');
    done();
  });
}

function returnsCard(doc, done) {
  const undo = async (row) => {
    if (!(await confirmAction(`Undo this return of ${row.qty} ${row.uom || ''}? It leaves stock again.`, 'Undo return'))) return;
    await api('documents.undoReturn', { id: row.id });
    done();
  };
  return h('div', { class: 'card' }, h('h3', null, 'Goods returned'),
    table([['Date', (r) => day(r.return_date)], ['Part No', 'part_no'], ['Description', 'description'], ['Qty', (r) => `${r.qty} ${r.uom || ''}`, 'n'],
      ['Remarks', 'note'], ['', (r) => h('button', { class: 'small', onclick: () => undo(r) }, 'Undo'), 'n']], doc.returns));
}

async function listDocuments(docType) {
  const type = listOf(docType);
  const ui = DOC_UI[type];
  highlight(ui.route);
  const types = PARTY_TYPES[type] || [type];
  const rows = (await Promise.all(types.map((t) => api('documents.list', { type: t })))).flat()
    .sort((a, b) => b.doc_date.localeCompare(a.doc_date) || b.id - a.id)
    .map((r) => ({ ...r, party_type: DOC_UI[r.doc_type].party === 'customer' ? 'Customer' : 'Supplier' }));
  const partyColumns = types.length > 1 ? [['Customer / Supplier', 'party_name'], ['Type', 'party_type']]
    : [[ui.party === 'customer' ? 'Customer' : 'Supplier', 'party_name']];
  const holder = h('div');
  const columns = [
    ['Number', (r) => (r.revision ? `${r.doc_no} Rev ${r.revision}` : r.doc_no)], ['Date', (r) => day(r.doc_date)],
    ...partyColumns, ...(type === 'GR' ? [['PO No', 'po_nos']] : []), [types.length > 1 ? 'Ref No' : ui.ref, 'ref_no'], ...(ui.noPrice ? [] : [['Total', (r) => inr(r.total), 'n']]),
    ...(ui.money ? [['Balance', (r) => (r.balance === null ? '' : inr(r.balance)), 'n']] : []),
    ['Status', (r) => badge(r.progress)],
    ...(CLOSABLE.includes(type) ? [['', (r) => statusActions(r, () => listDocuments(type)), 'n']] : []),
    ...(type === 'DC' ? [['Returnable', (r) => (r.returnable ? 'Yes' : '')]] : []),
    ...(type === 'QUOTE' ? [['', (r) => (r.progress === 'Open'
      ? h('button', { class: 'small', onclick: (e) => { e.stopPropagation(); editDocument('ORDER', { from: r.id }); } }, 'Convert to Order') : ''), 'n']] : []),
  ];
  let query = '';
  const filter = h('select', { 'aria-label': 'Status', style: 'width:auto', onchange: () => draw() },
    ['All', ...(FILTERS[type] || [])].map((s) => h('option', { value: s }, s === 'All' ? 'All statuses' : s)));
  const visible = () => rows.filter((r) => matches(r, query) && (filter.value === 'All' || r.progress === filter.value));
  const draw = () => holder.replaceChildren(table(columns, visible(), (r) => editDocument(r.doc_type, { id: r.id })));
  draw();
  const exportFields = [['Number', 'doc_no'], ['Revision', 'revision'], ['Date', (r) => day(r.doc_date)],
    ...partyColumns, ['GSTIN', 'party_gstin'], [types.length > 1 ? 'Ref No' : ui.ref, 'ref_no'],
    ['Taxable Value', 'subtotal'], ['Tax', 'tax_total'], ['Round Off', 'round_off'], ['Total', 'total'],
    ...(ui.money ? [['Balance', 'balance']] : []), ['Status', 'progress']];
  show(h('div', { class: 'bar' }, h('h1', null, ui.title), FILTERS[type] ? filter : null, searchBox((q) => { query = q; draw(); }),
    excelButton(ui.title, () => sheet(ui.title, exportFields, visible())),
    NOTE_TYPES.includes(type)
      ? h('span', { class: 'muted' }, `To raise one, open the ${type === 'SDN' ? 'goods receipt' : 'invoice'} and choose Debit/Credit Note.`)
      : h('button', { class: 'primary', onclick: () => editDocument(type, {}) }, `New ${ui.one}`)), holder);
}

// opts: {id} to open, {from} to create from a source document, {} for a blank one.
async function editDocument(type, opts) {
  const ui = DOC_UI[type];
  highlight(ui.route);
  const [parties, parts, settings] = await Promise.all([
    api('masters.list', { kind: `${ui.party}s` }), api('masters.list', { kind: 'parts' }), api('settings.get'),
  ]);
  let doc;
  if (opts.id) doc = await api('documents.get', { id: opts.id });
  else {
    doc = opts.from ? await api('documents.draftFrom', { type, sourceId: opts.from }) : { lines: [{}] };
    Object.assign(doc, { doc_date: today(), terms: settings.terms[{ CGR: 'GR', SDC: 'DC' }[type] || type] || '', affects_stock: 0 });
  }
  const locked = !!doc.id && (doc.status !== 'active' || !!doc.closed || doc.related.some((r) => r) || !!doc.returns?.length);
  const partyKey = `${ui.party}_id`;
  const companyState = settings.company.state_code || '';

  const partyOptions = [['', ['QUOTE', 'ENQ'].includes(type) ? '— new prospect (type name) —' : `— choose ${ui.party} —`],
    ...parties.filter((p) => p.active || p.id === doc[partyKey]).map((p) => [p.id, p.name])];
  const headFields = [
    { name: partyKey, label: ui.party === 'customer' ? 'Customer' : 'Supplier', type: 'select', options: partyOptions, cls: 'wide', disabled: !!(doc.source_id && doc[partyKey]) },
    ...(['QUOTE', 'ENQ'].includes(type) ? [{ name: 'party_name', label: 'Prospect name' }] : []),
    ...(!doc.id && !NOTE_TYPES.includes(type) ? [{ name: 'doc_no', label: 'Number (blank = automatic)' }] : []),
    { name: 'doc_date', label: 'Date', type: 'date' },
    { name: 'ref_no', label: ui.ref }, { name: 'ref_date', label: 'Ref Date', type: 'date' },
    ...(ui.due ? [{ name: 'due_date', label: ui.due, type: 'date' }, ...(ui.noPrice ? [] : [{ name: 'payment_terms_days', label: 'Payment Terms (days)', type: 'number' }])] : []),
    ...(['QUOTE', 'ORDER', 'PO'].includes(type) ? [{ name: 'delivery_terms', label: 'Delivery Terms' }] : []),
    ...(type === 'INVOICE' ? [{ name: 'dispatch_through', label: 'Dispatched Through' }, { name: 'destination', label: 'Destination' }, { name: 'eway_bill_no', label: 'E-way Bill No' }] : []),
    ...(['GR', 'CGR'].includes(type) ? [{ name: 'eway_bill_no', label: 'E-way Bill No' }] : []),
    ...(['DC', 'SDC'].includes(type) && !doc.source_id ? [{ name: 'returnable', label: 'Returnable (goods come back, e.g. job work)', type: 'checkbox', cls: 'wide', default: false },
      { name: 'due_date', label: 'Expected Return', type: 'date' }] : []),
    ...(['DC', 'SDC'].includes(type) ? [{ name: 'dispatch_through', label: 'Dispatched Through' }, { name: 'destination', label: 'Destination' }, { name: 'eway_bill_no', label: 'E-way Bill No' }] : []),
    ...(['QUOTE', 'ENQ'].includes(type) ? [{ name: 'subject', label: type === 'ENQ' ? 'Requirement' : 'Subject', cls: 'wide' }] : []),
    { name: 'party_contact', label: 'Kind Attention' }, { name: 'party_gstin', label: 'GSTIN' },
    { name: 'party_state', label: 'State' }, { name: 'party_state_code', label: 'State Code' },
    { name: 'party_address', label: 'Address', type: 'textarea', cls: 'wide' },
    ...(ui.party === 'customer' && type !== 'CGR' ? [{ name: 'ship_address', label: 'Shipping Address', type: 'textarea', cls: 'wide' }] : []),
  ];
  const head = h('div', { class: 'grid' }, headFields.map((f) => field(f, f.type === 'checkbox' ? !!doc[f.name] : doc[f.name])));
  const input = (name) => head.querySelector(`[name="${name}"]`);

  // ----- item lines -----
  const tbody = h('tbody');
  const totals = h('div', { class: 'totals' });
  const activeParts = parts.filter((p) => p.active);
  const datalist = h('datalist', { id: 'part-list' }, activeParts.map((p) => h('option', { value: p.part_no }, p.name)));
  // An enquiry lists what is wanted, without prices.
  const COLS = [['part', 'Part No', 130], ['description', 'Description', 0], ['hsn', 'HSN', 80], ['qty', 'Qty', 80], ['uom', 'UoM', 60],
    ['rate', 'Rate', 100], ['discount_pct', 'Disc %', 65], ['tax_percent', 'GST %', 65]].filter(([k]) => !ui.noPrice || ['part', 'description', 'qty', 'uom'].includes(k));

  const recalc = () => {
    let sub = 0;
    let tax = 0;
    [...tbody.children].forEach((tr) => {
      const v = (n) => Number(tr.querySelector(`[data-k="${n}"]`)?.value) || 0;
      const taxable = Math.round(v('qty') * v('rate') * (1 - v('discount_pct') / 100) * 100) / 100;
      sub += taxable;
      tax += Math.round(taxable * v('tax_percent')) / 100;
      const amount = tr.querySelector('.amount');
      if (amount) amount.textContent = inr(taxable);
    });
    if (ui.noPrice) { totals.replaceChildren(); return; }
    const exact = Math.round((sub + tax) * 100) / 100;
    const total = settings.options.round_off ? Math.round(exact) : exact;
    const code = input('party_state_code').value.trim();
    const inter = code && companyState && code !== companyState;
    const row = (k, v, cls) => h('div', { class: cls }, h('span', null, k), h('span', null, inr(v)));
    totals.replaceChildren(row('Taxable Value', sub),
      ...(inter ? [row('IGST', tax)] : [row('CGST', tax / 2), row('SGST', tax / 2)]),
      row('Round Off', total - exact), row('Total', total, 'grand'));
  };

  const addRow = (line) => {
    let partId = line.part_id || null;
    let sourceLine = line.source_line_id || null;
    const tr = h('tr');
    const cell = (k) => tr.querySelector(`[data-k="${k}"]`);
    tr.dataset.po = line.po_no || '';
    const initial = { ...line, part: line.part_no, tax_percent: line.tax_percent ?? (partId ? 0 : 18) };
    COLS.forEach(([k, , width]) => tr.append(h('td', { class: ['qty', 'rate', 'discount_pct', 'tax_percent'].includes(k) ? 'n' : null, style: width ? `width:${width}px` : null },
      h('input', { 'data-k': k, value: initial[k] ?? '', list: k === 'part' ? 'part-list' : null,
        type: ['qty', 'rate', 'discount_pct', 'tax_percent'].includes(k) ? 'number' : 'text', step: 'any', 'aria-label': k }))));
    if (PICKERS[type]) {
      const note = h('td', { class: 'po-cell' });
      const check = () => {
        const over = line.po_no ? Math.round((Number(cell('qty').value) - line.pending) * 1000) / 1000 : 0;
        note.replaceChildren(line.po_no || h('span', { class: 'muted' }, type === 'GR' ? 'No PO' : 'Direct'),
          line.po_no ? h('div', { class: over > 0 ? 'warn' : 'muted' }, over > 0 ? `${type === 'GR' ? 'Excess' : 'Over by'} ${over}` : `Pending ${line.pending}`) : '');
      };
      tr.append(note);
      tr.addEventListener('input', check);
      tr.check = check;
    }
    tr.append(ui.noPrice ? '' : h('td', { class: 'n amount' }),
      h('td', { style: 'width:36px' }, h('button', { type: 'button', class: 'small', title: 'Remove line', onclick: () => { tr.remove(); recalc(); } }, '×')));
    tr.addEventListener('input', recalc);
    cell('part').addEventListener('change', (e) => {
      const code = e.target.value.trim().toUpperCase();
      const part = activeParts.find((p) => p.part_no === code);
      if (partId !== (part?.id || null)) sourceLine = null; // a different part is no longer that source line
      partId = part ? part.id : null;
      if (code && !part) { toast(`Part ${code} is not in the Parts list`, 'error'); e.target.value = ''; return; }
      if (!part) return;
      e.target.value = part.part_no;
      cell('description').value = part.name;
      cell('uom').value = part.uom;
      if (cell('hsn')) cell('hsn').value = part.hsn || '';
      if (cell('rate')) cell('rate').value = part[ui.rate];
      recalc();
    });
    tr.read = () => ({
      part_id: partId, source_line_id: sourceLine, remarks: line.remarks,
      ...Object.fromEntries(COLS.filter(([k]) => k !== 'part').map(([k]) => [k, cell(k).value])),
    });
    tr.excess = () => {
      const over = line.po_no && sourceLine ? Math.round((Number(cell('qty').value) - line.pending) * 1000) / 1000 : 0;
      return over > 0 ? `${cell('part').value || cell('description').value}: ${over} more than ${line.po_no}` : null;
    };
    tbody.append(tr);
    tr.check?.();
  };
  doc.lines.forEach(addRow);

  input(partyKey).addEventListener('change', (e) => {
    const p = parties.find((x) => String(x.id) === e.target.value) || {};
    const set = (n, v) => { if (input(n)) input(n).value = v ?? ''; };
    set('party_address', p.address); set('ship_address', p.shipping_address); set('party_gstin', p.gstin);
    set('party_state', p.state); set('party_state_code', p.state_code);
    set('party_contact', ui.party === 'customer' ? p.person_incharge : p.contact_person);
    if (p.payment_terms_days) set('payment_terms_days', p.payment_terms_days);
    recalc();
  });
  input('party_state_code').addEventListener('input', recalc);

  const blank = (tr) => !tr.read().part_id && !tr.querySelector('[data-k="description"]').value.trim();
  const picker = PICKERS[type] && !locked ? sourcePicker(PICKERS[type], {
    partyInput: input(partyKey),
    except: doc.id || null,
    linked: [...new Set(doc.lines.map((l) => l.po_no).filter(Boolean))],
    onAdd: (lines, from) => {
      if (type === 'INVOICE' && !input('ref_no').value) input('ref_no').value = from.ref_no || '';
      [...tbody.children].filter(blank).forEach((tr) => tr.remove());
      lines.forEach(addRow);
      recalc();
    },
    onRemove: (number) => {
      [...tbody.children].filter((tr) => tr.dataset.po === number).forEach((tr) => tr.remove());
      if (!tbody.children.length) addRow({});
      recalc();
    },
  }) : null;

  const bottom = h('div', { class: 'grid' },
    field({ name: 'notes', label: NOTE_TYPES.includes(type) ? 'Reason / Remarks' : 'Remarks', type: 'textarea', cls: 'wide' }, doc.notes),
    field({ name: 'terms', label: 'Terms & Conditions', type: 'textarea', cls: 'wide' }, doc.terms),
    ui.returns ? field({ name: 'affects_stock', label: ui.returns, type: 'checkbox', cls: 'full', default: false }, !!doc.affects_stock) : null);

  const save = async (revise) => {
    const data = {
      ...values(head), ...values(bottom), doc_type: type, id: doc.id, revise, source_id: doc.source_id,
      lines: [...tbody.children].map((tr) => tr.read()),
    };
    data[partyKey] = Number(input(partyKey).value) || null;
    const excess = type === 'GR' ? [...tbody.children].map((tr) => tr.excess()).filter(Boolean) : [];
    if (excess.length && !(await confirmAction(`Excess material: ${excess.join('; ')}. Receive it anyway?`, 'Receive excess'))) return;
    const saved = await api('documents.save', data);
    await files?.flush({ doc_id: saved.id });
    if (saved.excess.length) {
      toast(`${saved.doc_no} saved with excess: ${saved.excess.map((x) => `${x.part_no} +${x.qty} (${x.po_no})`).join(', ')}`, 'error');
    } else toast(`${ui.one} ${saved.doc_no} saved`);
    editDocument(type, { id: saved.id });
  };

  const available = ui.money && doc.id ? await api('advances.available', { doc_id: doc.id }) : [];
  const files = FILE_PANELS[type] ? await attachmentPanel({ title: FILE_PANELS[type], owner: doc.id ? { doc_id: doc.id } : null }) : null;
  const actions = [h('button', { onclick: () => listDocuments(type) }, 'Back')];
  // A new receipt or challan starts by saying whether it is for a supplier or a customer.
  const pair = !doc.id && !opts.from && PARTY_TYPES[listOf(type)];
  const partySwitch = pair ? h('select', { 'aria-label': 'Party type', style: 'width:auto', onchange: (e) => editDocument(e.target.value, {}) },
    pair.map((t) => h('option', { value: t }, DOC_UI[t].party === 'customer' ? 'Customer' : 'Supplier'))) : null;
  if (partySwitch) partySwitch.value = type;
  if (doc.id) {
    actions.push(h('button', { onclick: () => preview({ kind: 'doc', id: doc.id }) }, 'Print / PDF'));
    if (type === 'ORDER') actions.push(h('button', { onclick: () => preview({ kind: 'ack', id: doc.id }) }, 'Order Acknowledgement'));
    actions.push(excelButton(doc.doc_no, () => {
      const items = sheet('Items', [['#', 'line_no'], ['Part No', 'part_no'], ['Description', 'description'], ['HSN', 'hsn'],
        ['Qty', 'qty'], ['UoM', 'uom'], ['Rate', 'rate'], ['Disc %', 'discount_pct'], ['GST %', 'tax_percent'],
        ['Taxable', 'taxable'], ['Tax', 'tax_amount'], ['Amount', 'amount']], doc.lines);
      const details = { name: 'Details', columns: ['Field', 'Value'], rows: [['Number', doc.doc_no], ['Date', day(doc.doc_date)],
        [ui.party === 'customer' ? 'Customer' : 'Supplier', doc.party_name], ['GSTIN', doc.party_gstin], [ui.ref, doc.ref_no],
        ['Taxable Value', doc.subtotal], ['Tax', doc.tax_total], ['Round Off', doc.round_off], ['Total', doc.total]] };
      return [items, details];
    }));
    if (doc.status === 'active') {
      (doc.closed ? [] : ui.next || []).filter(([t]) => !(type === 'DC' && t === 'INVOICE' && (doc.progress === 'Invoiced' || doc.returnable))).forEach(([t, label]) => actions.push(h('button', { onclick: () => editDocument(t, { from: doc.id }) }, label)));
      if (ui.money && doc.balance !== 0) {
        actions.push(h('button', { onclick: () => recordPayment(doc, () => editDocument(type, { id: doc.id })) }, doc.balance < 0 ? 'Record Refund' : 'Record Payment'));
      }
      const reload = () => editDocument(type, { id: doc.id });
      if (HAS_STATUS.includes(type)) {
        actions.push(h('button', { onclick: () => newAdvance(type === 'ORDER' ? 'IN' : 'OUT', { party_id: doc[partyKey], ref_doc_id: doc.id }, reload) }, 'Record Advance'));
      }
      if (ui.money && doc.balance > 0 && available.length) {
        actions.push(h('button', { class: 'primary', onclick: () => adjustAdvance({ doc }, reload) }, 'Adjust Advance'));
      }
      if (doc.returnable && doc.progress === 'Pending return') {
        actions.push(h('button', { class: 'primary', onclick: () => recordReturn(doc, reload) }, 'Record Return'));
      }
      if (CLOSABLE.includes(type) && (doc.closed || doc.progress === OPEN_STATE[type])) {
        actions.push(h('button', { onclick: () => setClosed(doc, !doc.closed, reload) }, doc.closed ? 'Reopen' : `Mark ${ui.closeWord ? 'Closed' : 'Completed'}`));
      }
      actions.push(h('button', { class: 'danger', onclick: () => cancelDocument(doc, reload) }, 'Cancel Document'));
    }
  }
  if (!locked) {
    if (type === 'QUOTE' && doc.id) actions.push(h('button', { onclick: () => save(true) }, 'Save as Revision'));
    actions.push(h('button', { class: 'primary', onclick: () => save(false) }, 'Save'));
  }

  const summary = [doc.source_no && `From ${doc.source_no}`, doc.progress && `Status: ${doc.progress}`,
    doc.related?.length && `Used in ${doc.related.join(', ')}`,
    ui.money && doc.id && doc.status === 'active' && `Paid ${inr(doc.paid)}${doc.advance ? `, advance adjusted ${inr(doc.advance)}` : ''}, balance ${inr(doc.balance)}`,
    type === 'ORDER' && doc.advance_paid > 0 && `Advance received ${inr(doc.advance_paid)}, still to pay ${inr(doc.advance_pending)}`,
    available.length && `Unused advance available: ${inr(available.reduce((s, a) => s + a.unused, 0))}`].filter(Boolean).join('  •  ');

  const form = h('fieldset', { disabled: locked, style: 'border:0;padding:0;margin:0;min-width:0' },
    h('div', { class: 'card' }, head),
    h('div', { class: 'card' }, datalist,
      h('table', { class: 'lines' }, h('thead', null, h('tr', null, COLS.map(([, label]) => h('th', null, label)), PICKERS[type] ? h('th', null, type === 'GR' ? 'PO' : 'Order') : null,
        ui.noPrice ? null : h('th', { class: 'n' }, 'Amount'), h('th'))), tbody),
      h('button', { type: 'button', class: 'small', style: 'margin-top:8px', onclick: () => { addRow({}); recalc(); } }, '+ Add item'),
      totals),
    h('div', { class: 'card' }, bottom));

  if (picker) form.firstChild.after(picker);
  const returned = doc.returns?.length ? returnsCard(doc, () => editDocument(type, { id: doc.id })) : null;
  show(h('div', { class: 'bar' }, h('h1', null, doc.id ? `${ui.one} ${doc.doc_no}` : `New ${ui.one}`), actions),
    summary ? h('p', { class: 'muted' }, summary) : [],
    partySwitch ? h('div', { class: 'bar' }, listOf(type) === 'GR' ? 'Received from a' : 'Deliver to a', partySwitch) : [], form);
  const adjustments = doc.advance_uses?.length ? h('div', { class: 'card' }, h('h3', null, 'Advance adjusted'),
    table([['Advance', 'adv_no'], ['Date', (u) => day(u.use_date)], ['Amount', (u) => inr(u.amount), 'n'],
      ['', (u) => h('button', { class: 'small', onclick: async () => {
        if (!(await confirmAction(`Take back ${inr(u.amount)} of ${u.adv_no} from this bill?`, 'Undo'))) return;
        await api('advances.undo', { id: u.id });
        editDocument(type, { id: doc.id });
      } }, 'Undo'), 'n']], doc.advance_uses)) : null;
  $main.append(...[adjustments, returned, files?.element].filter(Boolean));
  recalc();
}

Object.entries(DOC_UI).filter(([type]) => listOf(type) === type)
  .forEach(([type, ui]) => { VIEWS[ui.route] = () => listDocuments(type); });
