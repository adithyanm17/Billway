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

// Yes or No saves the document either way; closing the question goes back to it.
const askToSave = (name, list) => new Promise((resolve) => {
  const dlg = modal('New name', h('p', null, `"${name}" is not in ${list}. Save it there too?`), async () => resolve(true), 'Yes, save it');
  const no = dlg.querySelector('.actions button');
  no.textContent = 'No';
  no.addEventListener('click', () => resolve(false));
  dlg.addEventListener('close', () => resolve(null));
});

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
function sourcePicker(cfg, { partyInput, nameInput, except, linked, onAdd, onRemove }) {
  const typedName = () => nameInput.value.trim().toLowerCase();
  const theirs = (po) => (po.party_id ? String(po.party_id) === partyInput.value : !partyInput.value && po.party_name.toLowerCase() === typedName());
  const chosen = new Set(linked);
  let pending = [];
  const list = h('div', { class: 'po-list' });
  const typed = h('input', { placeholder: `Type a ${cfg.word} number and press Enter`, 'aria-label': 'Source number', list: 'po-numbers', style: 'width:300px' });
  const numbers = h('datalist', { id: 'po-numbers' });

  const draw = () => {
    const party = partyInput.value || typedName();
    const shown = pending.filter((po) => !party || theirs(po));
    numbers.replaceChildren(...shown.map((po) => h('option', { value: po.doc_no }, po.party_name)));
    list.replaceChildren(...(!party ? [h('span', { class: 'muted' }, `Choose the ${cfg.partyWord} to see what is pending, or type a ${cfg.word} number.`)]
      : !shown.length ? [h('span', { class: 'muted' }, cfg.none)]
        : shown.map((po) => h('label', { class: 'check' },
          h('input', { type: 'checkbox', 'data-po': po.doc_no, checked: chosen.has(po.doc_no), onchange: (e) => (e.target.checked ? add(po) : remove(po.doc_no)) }),
          `${po.doc_no} (${day(po.doc_date)}, ${po.lines.length} item${po.lines.length > 1 ? 's' : ''} pending)`))));
  };
  const add = (po) => {
    if (!theirs(po)) {
      partyInput.value = po.party_id ? String(po.party_id) : '';
      partyInput.dispatchEvent(new Event('change'));
      nameInput.value = po.party_name;
    }
    if (!chosen.has(po.doc_no)) { chosen.add(po.doc_no); onAdd(po.lines, po); }
    draw();
  };
  const remove = (number) => { chosen.delete(number); onRemove(number); draw(); };

  typed.addEventListener('keydown', (e) => {
    if (e.key !== 'Enter') return;
    e.preventDefault();
    const po = pending.find((p) => p.doc_no.toLowerCase() === typed.value.trim().toLowerCase());
    const party = partyInput.value || typedName();
    if (!po) toast(`No pending ${cfg.word} with number ${typed.value.trim()}`, 'error');
    else if (party && !theirs(po) && chosen.size) toast(`${po.doc_no} belongs to ${po.party_name}`, 'error');
    else { typed.value = ''; add(po); }
  });
  partyInput.addEventListener('change', () => {
    // Another party's documents cannot stay on this one.
    [...chosen].forEach((number) => {
      const po = pending.find((p) => p.doc_no === number);
      if (po && !theirs(po)) remove(number);
    });
    draw();
  });
  nameInput.addEventListener('input', draw);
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
    table([['Date', (r) => day(r.return_date)], ['Item No', 'part_no'], ['Description', 'description'], ['Qty', (r) => `${r.qty} ${r.uom || ''}`, 'n'],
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
    ...partyColumns, ...(type === 'PO' ? [['Kind', (r) => (r.service ? 'Service' : 'Material')]] : []), ...(type === 'GR' ? [['PO No', 'po_nos']] : []), [types.length > 1 ? 'Ref No' : ui.ref, 'ref_no'], ...(ui.noPrice ? [] : [['Total', (r) => inr(r.total), 'n']]),
    ...(ui.money ? [['Balance', (r) => (r.balance === null ? '' : inr(r.balance)), 'n']] : []),
    ['Status', (r) => badge(r.progress)],
    ...(CLOSABLE.includes(type) ? [['', (r) => statusActions(r, () => listDocuments(type)), 'n']] : []),
    ...(type === 'DC' ? [['Returnable', (r) => (r.returnable ? 'Yes' : '')]] : []),
    ...(type === 'QUOTE' ? [['', (r) => (r.progress === 'Open'
      ? h('button', { class: 'small', onclick: (e) => { e.stopPropagation(); editDocument('ORDER', { from: r.id }); } }, 'Convert to Order') : ''), 'n']] : []),
    ['', (r) => deleteButton(`${DOC_UI[r.doc_type].one} ${r.doc_no}`, 'documents.delete', r.id, () => listDocuments(type)), 'n'],
  ];
  let query = '';
  const filter = h('select', { 'aria-label': 'Status', style: 'width:auto', onchange: () => draw() },
    ['All', ...(FILTERS[type] || [])].map((s) => h('option', { value: s }, s === 'All' ? 'All statuses' : s)));
  const visible = () => rows.filter((r) => matches(r, query) && (filter.value === 'All' || r.progress === filter.value));
  const draw = () => holder.replaceChildren(table(columns, visible(), (r) => editDocument(r.doc_type, { id: r.id })));
  draw();
  const exportFields = [['Number', 'doc_no'], ['Revision', 'revision'], ['Date', (r) => day(r.doc_date)],
    ...partyColumns, ['GSTIN', 'party_gstin'], [types.length > 1 ? 'Ref No' : ui.ref, 'ref_no'],
    ['Taxable Value', 'subtotal'], ['Extra Charges', 'charges_total'], ['Tax Before GST', 'pre_tax_total'], ['Tax', 'tax_total'], ['Other Tax', 'other_tax_total'], ['Round Off', 'round_off'], ['Total', 'total'],
    ...(ui.money ? [['Balance', 'balance']] : []), ['Status', 'progress']];
  show(h('div', { class: 'bar' }, h('h1', null, ui.title), FILTERS[type] ? filter : null, searchBox((q) => { query = q; draw(); }),
    excelButton(ui.title, () => sheet(ui.title, exportFields, visible())),
    NOTE_TYPES.includes(type)
      ? h('span', { class: 'muted' }, `To raise one, open the ${type === 'SDN' ? 'goods receipt' : 'invoice'} and choose Debit/Credit Note.`)
      : [type === 'PO' ? h('button', { onclick: () => editDocument(type, { service: true }) }, 'New Service PO') : null,
        h('button', { class: 'primary', onclick: () => editDocument(type, {}) }, `New ${ui.one}`)]), holder);
}

const AUTO_NUMBERED = ['QUOTE', 'ORDER', 'INVOICE', 'PO', 'GR', 'CGR'];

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
    doc = opts.from ? await api('documents.draftFrom', { type, sourceId: opts.from }) : { lines: [{}], service: opts.service ? 1 : 0 };
    Object.assign(doc, { doc_date: today(), terms: settings.terms[{ CGR: 'GR', SDC: 'DC' }[type] || type] || '', affects_stock: 0 });
  }
  const locked = !!doc.id && doc.status !== 'active'; // only cancelled and superseded documents are read-only
  const partyKey = `${ui.party}_id`;
  const companyState = settings.company.state_code || '';

  const partyLabel = ui.party === 'customer' ? 'Customer' : 'Supplier';
  const fixedParty = !!(doc.source_id && (doc[partyKey] || NOTE_TYPES.includes(type)));
  const enquiry = type === 'ENQ';
  const partyOptions = [['', `— choose ${ui.party} —`],
    ...parties.filter((p) => p.active || p.id === doc[partyKey]).map((p) => [p.id, p.name])];
  const headFields = [
    { name: partyKey, label: partyLabel, type: 'select', options: partyOptions, cls: 'wide', disabled: fixedParty },
    { name: 'party_name', label: `${partyLabel} (pick or type a new name)`, list: `${ui.party}-names`, cls: 'wide', disabled: fixedParty },
    // These are always numbered in sequence; the box only shows the number the save will give.
    ...(!doc.id && !NOTE_TYPES.includes(type) ? [AUTO_NUMBERED.includes(type)
      ? { name: 'auto_no', label: 'Number (automatic)', disabled: true } : { name: 'doc_no', label: 'Number (blank = automatic)' }] : []),
    { name: 'doc_date', label: 'Date', type: 'date' },
    { name: 'ref_no', label: ui.ref }, { name: 'ref_date', label: 'Ref Date', type: 'date' },
    ...(['ENQ', 'QUOTE', 'ORDER', 'INVOICE'].includes(type) ? [{ name: 'referred_by', label: 'Referred by' }] : []),
    ...(ui.due ? [{ name: 'due_date', label: ui.due, type: 'date' }, ...(ui.noPrice ? [] : [{ name: 'payment_terms_days', label: 'Payment Terms (days)', type: 'number' }])] : []),
    ...(['QUOTE', 'ORDER', 'PI', 'PO'].includes(type) ? [{ name: 'delivery_terms', label: 'Delivery Terms' }] : []),
    ...(['QUOTE', 'ORDER', 'PI'].includes(type) ? [{ name: 'payment_terms', label: 'Payment Terms in words (blank = the days, spelt out)', cls: 'wide' }] : []),
    ...(type === 'INVOICE' ? [{ name: 'dispatch_through', label: 'Dispatched Through' }, { name: 'destination', label: 'Destination' }, { name: 'eway_bill_no', label: 'E-way Bill No' }] : []),
    ...(['GR', 'CGR'].includes(type) ? [{ name: 'eway_bill_no', label: 'E-way Bill No' }] : []),
    ...(['DC', 'SDC'].includes(type) && !doc.source_id ? [{ name: 'returnable', label: 'Returnable (goods come back, e.g. job work)', type: 'checkbox', cls: 'wide', default: false },
      { name: 'due_date', label: 'Expected Return', type: 'date' }] : []),
    ...(['DC', 'SDC'].includes(type) ? [{ name: 'dispatch_through', label: 'Dispatched Through' }, { name: 'destination', label: 'Destination' }, { name: 'eway_bill_no', label: 'E-way Bill No' }] : []),
    ...(['QUOTE', 'ENQ'].includes(type) ? [{ name: 'subject', label: type === 'ENQ' ? 'Requirement' : 'Subject', cls: 'wide' }] : []),
    ...(enquiry ? [] : [{ name: 'party_contact', label: 'Kind Attention' }, { name: 'party_gstin', label: 'GSTIN' },
      { name: 'party_state', label: 'State' }, { name: 'party_state_code', label: 'State Code' },
      { name: 'party_address', label: 'Address', type: 'textarea', cls: 'wide' },
      ...(ui.party === 'customer' && type !== 'CGR' ? [{ name: 'ship_address', label: 'Shipping Address', type: 'textarea', cls: 'wide' }] : [])]),
  ];
  const head = h('div', { class: 'grid' }, headFields.map((f) => field(f, f.type === 'checkbox' ? !!doc[f.name] : doc[f.name])));
  const input = (name) => head.querySelector(`[name="${name}"]`);
  if (input('auto_no')) {
    const showNext = async () => {
      input('auto_no').value = await api('numbering.next', { doc_type: type, doc_date: input('doc_date').value,
        series: type === 'CGR' ? 'GR' : type === 'PO' && doc.service ? 'SPO' : type });
    };
    input('doc_date').addEventListener('change', showNext);
    await showNext();
  }
  {
    // One box to pick or type; the list behind it still holds which saved customer it is.
    const select = input(partyKey);
    const box = input('party_name');
    select.closest('label').style.display = 'none';
    head.append(h('datalist', { id: `${ui.party}-names` }, partyOptions.slice(1).map(([, name]) => h('option', { value: name }))));
    select.addEventListener('change', () => { if (select.value) box.value = select.selectedOptions[0].textContent; });
    box.addEventListener('input', () => {
      const found = parties.find((p) => p.name.toLowerCase() === box.value.trim().toLowerCase());
      const id = found ? String(found.id) : '';
      if (select.value === id) return;
      select.value = id;
      select.dispatchEvent(new Event('change'));
    });
  }

  // ----- item lines -----
  const tbody = h('tbody');
  const totals = h('div', { class: 'totals' });
  const activeParts = parts.filter((p) => p.active);
  const datalist = h('datalist', { id: 'part-list' }, activeParts.map((p) => h('option', { value: p.part_no }, p.name)));
  const taxes = settings.taxes;
  const gstRates = taxes.filter((t) => t.type === 'gst').map((t) => t.rate);
  const usualRate = gstRates.includes(18) ? 18 : gstRates[0] || 0;
  const hasOther = taxes.some((t) => t.type === 'other') || doc.lines.some((l) => l.tax2_name);
  const isQuote = type === 'QUOTE';
  // The tax added on the whole amount before GST, one for the document.
  const beforeTaxes = taxes.filter((t) => t.type === 'before').map((t) => [t.name, t.rate]);
  if (doc.pre_tax_name && !beforeTaxes.some(([n]) => n === doc.pre_tax_name)) beforeTaxes.push([doc.pre_tax_name, doc.pre_tax_percent]);
  const preSelect = !ui.noPrice && beforeTaxes.length ? h('select', { 'aria-label': 'Tax on total before GST', onchange: () => recalc() },
    h('option', { value: '' }, 'None'), beforeTaxes.map(([n, rate]) => h('option', { value: n, 'data-rate': rate }, `${n} (${rate}%)`))) : null;
  if (preSelect) preSelect.value = doc.pre_tax_name || '';
  // An enquiry lists what is wanted, without prices.
  const COLS = [['part', 'Item No', 88], ['description', 'Description', 0], ...(isQuote ? [] : [['hsn', 'HSN', 58]]), ['qty', 'Qty', 62], ['uom', 'UoM', 74],
    ['rate', 'Rate', 76], ['discount_pct', 'Disc %', 48], ['tax_percent', 'Tax', 88], ...(hasOther ? [['tax2', 'Other tax', 76]] : []),
    ...(isQuote ? [['remarks', 'Remarks', 90]] : [])]
    .filter(([k]) => !(doc.service && k === 'part')).map(([k, label, w]) => [k, doc.service && k === 'hsn' ? 'SAC' : label, w]).filter(([k]) => !ui.noPrice || ['part', 'description', 'qty', 'uom'].includes(k));
  const SAME = ['part', 'description', 'hsn', 'uom']; // shared by all quantity rows of one item
  let chargesBox = null;

  const recalc = () => {
    let sub = 0;
    let tax = 0;
    const others = new Map();
    let charged = 0;
    [...tbody.children].forEach((tr) => {
      const v = (n) => Number(tr.querySelector(`[data-k="${n}"]`)?.value) || 0;
      const taxable = Math.round(v('qty') * v('rate') * (1 - v('discount_pct') / 100) * 100) / 100;
      sub += taxable;
      tax += Math.round(taxable * v('tax_percent')) / 100;
      const other = tr.querySelector('[data-k="tax2"]');
      if (other?.value) others.set(other.value, (others.get(other.value) || 0) + Math.round(taxable * rateOf(other)) / 100);
      const amount = tr.querySelector('.amount');
      if (amount) amount.textContent = inr(taxable);
    });
    if (ui.noPrice) { totals.replaceChildren(); return; }
    (chargesBox?.read() || []).forEach((c) => {
      charged += Number(c.amount) || 0;
      tax += Math.round((Number(c.amount) || 0) * (Number(c.tax_percent) || 0)) / 100;
    });
    // Every other tax is worked out on the amount including the tax on total.
    const prePct = rateOf(preSelect);
    const preTotal = Math.round((sub + charged) * prePct) / 100;
    tax = Math.round(tax * (100 + prePct)) / 100;
    others.forEach((v, name) => others.set(name, Math.round(v * (100 + prePct)) / 100));
    const otherTotal = [...others.values()].reduce((s, x) => s + x, 0);
    const exact = Math.round((sub + charged + preTotal + tax + otherTotal) * 100) / 100;
    const total = settings.options.round_off ? Math.round(exact) : exact;
    const code = (input('party_state_code')?.value.trim() || '');
    const inter = code && companyState && code !== companyState;
    const row = (k, v, cls) => h('div', { class: cls }, h('span', null, k), h('span', null, inr(v)));
    totals.replaceChildren(row('Taxable Value', sub), ...(charged ? [row('Extra Charges', charged)] : []),
      ...(preTotal ? [row(`${preSelect.value} ${prePct}%`, preTotal)] : []),
      ...(inter ? [row('IGST', tax)] : [row('CGST', tax / 2), row('SGST', tax / 2)]), ...[...others].map(([name, v]) => row(name, v)),
      row('Round Off', total - exact), row('Total', total, 'grand'));
  };

  const addRow = (line, after) => {
    let partId = line.part_id || null;
    let sourceLine = line.source_line_id || null;
    let hsn = line.hsn || ''; // kept for later documents even where no HSN box is shown
    const tr = h('tr');
    const cell = (k) => tr.querySelector(`[data-k="${k}"]`);
    tr.dataset.po = line.po_no || '';
    const initial = { ...line, part: line.part_no, tax_percent: line.tax_percent ?? usualRate };
    let same = !!line.same_item;
    const control = (k) => {
      if (k === 'tax_percent') return gstSelect(taxes, initial.tax_percent, { 'data-k': k, 'aria-label': k });
      if (k === 'tax2') return otherSelect(taxes, line.tax2_name, line.tax2_percent, { 'data-k': k, 'aria-label': k });
      if (k === 'uom') return uomSelect(initial.uom, { 'data-k': k, 'aria-label': k });
      const number = ['qty', 'rate', 'discount_pct'].includes(k);
      return h('input', { 'data-k': k, value: initial[k] ?? '', list: k === 'part' ? 'part-list' : null, type: number ? 'number' : 'text', step: 'any', 'aria-label': k });
    };
    COLS.forEach(([k, , width]) => tr.append(h('td', { 'data-col': k, class: ['qty', 'rate', 'discount_pct'].includes(k) ? 'n' : null,
      style: width ? `width:${width}px;min-width:${width}px` : 'min-width:130px' }, control(k))));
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
      h('td', { class: 'row-buttons' },
        isQuote ? h('button', { type: 'button', class: 'small', title: 'Another quantity and price of this item', onclick: () => {
          const copy = tr.read();
          let last = tr;
          while (last.nextElementSibling?.isSame()) last = last.nextElementSibling;
          addRow({ part_id: copy.part_id, part_no: cell('part').value, description: cell('description').value, hsn: copy.hsn,
            uom: cell('uom').value, rate: copy.rate, discount_pct: copy.discount_pct, tax_percent: copy.tax_percent,
            tax2_name: copy.tax2_name, tax2_percent: copy.tax2_percent, qty: '', same_item: true }, last);
          recalc();
        } }, '+ Qty') : null, ' ',
        h('button', { type: 'button', class: 'small', title: 'Remove line', onclick: () => { tr.remove(); arrange(); recalc(); } }, '×')));
    tr.addEventListener('input', recalc);
    tr.addEventListener('change', recalc);
    tr.isSame = () => same;
    // A quantity row takes the item of the row above it; the first row can never be one.
    tr.follow = (above) => {
      if (!above) same = false;
      tr.classList.toggle('same', same);
      if (!same) return;
      SAME.forEach((k) => {
        if (!cell(k)) return;
        const { value } = above.querySelector(`[data-k="${k}"]`);
        if (k === 'uom') setUom(cell(k), value); else cell(k).value = value;
      });
      hsn = above.read().hsn;
      partId = above.read().part_id;
    };
    cell('part')?.addEventListener('change', (e) => {
      const code = e.target.value.trim().toUpperCase();
      const part = activeParts.find((p) => p.part_no === code);
      if (partId !== (part?.id || null)) sourceLine = null; // a different part is no longer that source line
      partId = part ? part.id : null;
      if (code && !part && ['ENQ', 'QUOTE', 'PI'].includes(type)) { e.target.value = code; arrange(); return; } // not in the list: kept as typed
      if (code && !part) { toast(`Item ${code} is not in the Items list`, 'error'); e.target.value = ''; return; }
      if (!part) return;
      e.target.value = part.part_no;
      cell('description').value = part.name;
      setUom(cell('uom'), part.uom);
      hsn = part.hsn || '';
      if (cell('hsn')) cell('hsn').value = hsn;
      if (cell('rate')) cell('rate').value = part[ui.rate];
      arrange();
      recalc();
    });
    cell('description').addEventListener('change', () => arrange());
    // What a screen does not show is kept as it was on the line.
    tr.read = () => ({
      id: line.id, hsn, part_id: partId, part_no: cell('part')?.value.trim().toUpperCase(), source_line_id: sourceLine, remarks: line.remarks, same_item: same,
      tax2_name: line.tax2_name, tax2_percent: line.tax2_percent,
      ...Object.fromEntries(COLS.filter(([k]) => !['part', 'tax2'].includes(k)).map(([k]) => [k, cell(k).value])),
      ...(cell('tax2') ? { tax2_name: cell('tax2').value, tax2_percent: rateOf(cell('tax2')) } : {}),
    });
    tr.excess = () => {
      const over = line.po_no && sourceLine ? Math.round((Number(cell('qty').value) - line.pending) * 1000) / 1000 : 0;
      return over > 0 ? `${cell('part')?.value || cell('description').value}: ${over} more than ${line.po_no}` : null;
    };
    if (after) after.after(tr); else tbody.append(tr);
    tr.follow(tr.previousElementSibling);
    tr.check?.();
  };
  const arrange = () => [...tbody.children].forEach((tr) => tr.follow(tr.previousElementSibling));
  doc.lines.forEach((l) => addRow(l));

  if (!ui.noPrice) chargesBox = chargesEditor(taxes, doc.charges || [], () => recalc());
  const tablesBox = isQuote ? tablesEditor(doc.extra_tables || []) : null;
  // One choice that sets the tax of every line at once.
  const applyAll = (k, select) => {
    select.prepend(h('option', { value: '-' }, 'Choose…'));
    select.value = '-';
    select.addEventListener('change', () => {
      if (select.value === '-') return;
      [...tbody.querySelectorAll(`[data-k="${k}"]`)].forEach((el) => { el.value = select.value; });
      recalc();
    });
    return select;
  };
  const allTaxes = ui.noPrice ? null : h('div', { class: 'bar tax-all' }, h('span', { class: 'muted' }, 'Tax for all items'),
    applyAll('tax_percent', gstSelect(taxes, usualRate, { 'aria-label': 'Tax for all items' })),
    hasOther ? [h('span', { class: 'muted' }, 'Other tax for all items'), applyAll('tax2', otherSelect(taxes, '', 0, { 'aria-label': 'Other tax for all items' }))] : null,
    preSelect ? [h('span', { class: 'muted' }, 'Tax on total, before GST'), preSelect] : null);

  input(partyKey).addEventListener('change', (e) => {
    const p = parties.find((x) => String(x.id) === e.target.value) || {};
    const set = (n, v) => { if (input(n)) input(n).value = v ?? ''; };
    set('party_address', p.address); set('ship_address', p.shipping_address); set('party_gstin', p.gstin);
    set('party_state', p.state); set('party_state_code', p.state_code);
    set('party_contact', ui.party === 'customer' ? p.person_incharge : p.contact_person);
    if (p.payment_terms_days) set('payment_terms_days', p.payment_terms_days);
    recalc();
  });
  input('party_state_code')?.addEventListener('input', recalc);

  const blank = (tr) => !tr.read().part_id && !tr.read().part_no && !tr.querySelector('[data-k="description"]').value.trim();
  const picker = PICKERS[type] && !locked ? sourcePicker(PICKERS[type], {
    partyInput: input(partyKey),
    nameInput: input('party_name'),
    except: doc.id || null,
    linked: [...new Set(doc.lines.map((l) => l.po_no).filter(Boolean))],
    onAdd: (lines, from) => {
      if (type === 'INVOICE' && !input('ref_no').value) input('ref_no').value = from.ref_no || '';
      if (input('referred_by') && !input('referred_by').value) input('referred_by').value = from.referred_by || '';
      [...tbody.children].filter(blank).forEach((tr) => tr.remove());
      lines.forEach((l) => addRow(l));
      if (preSelect && from.pre_tax_name) preSelect.value = from.pre_tax_name;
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
    enquiry ? null : field({ name: 'terms', label: 'Terms & Conditions', type: 'textarea', cls: 'wide' }, doc.terms),
    ui.returns ? field({ name: 'affects_stock', label: ui.returns, type: 'checkbox', cls: 'full', default: false }, !!doc.affects_stock) : null,
    isQuote ? field({ name: 'price_options', label: 'Quantity rows are price options (do not print a grand total)', type: 'checkbox', cls: 'full', default: false }, !!doc.price_options) : null);

  const save = async (revise) => {
    const data = {
      ...values(head), ...values(bottom), doc_type: type, id: doc.id, revise, source_id: doc.source_id, service: !!doc.service,
      lines: [...tbody.children].map((tr) => tr.read()),
      charges: chargesBox?.read(), extra_tables: tablesBox?.read(),
      pre_tax_name: preSelect?.value, pre_tax_percent: rateOf(preSelect),
    };
    data[partyKey] = Number(input(partyKey).value) || null;
    data.party_name = input('party_name').value.trim();
    // A name that is not in the masters is added only if wanted. Asked once, not on every later save.
    const unsaved = !data[partyKey] && data.party_name && !NOTE_TYPES.includes(type)
      && !(doc.id && data.party_name.toLowerCase() === String(doc.party_name).toLowerCase());
    if (unsaved) {
      data.save_party = await askToSave(data.party_name, `${partyLabel}s`);
      if (data.save_party === null) return;
    }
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
      const items = sheet('Items', [['#', 'line_no'], ['Item No', 'part_no'], ['Description', 'description'], ...(isQuote ? [] : [['HSN', 'hsn']]),
        ['Qty', 'qty'], ['UoM', 'uom'], ['Rate', 'rate'], ['Disc %', 'discount_pct'], ['GST %', 'tax_percent'], ['Other Tax', 'tax2_name'], ['Other Tax %', 'tax2_percent'], ['Remarks', 'remarks'],
        ['Taxable', 'taxable'], ['Tax', 'tax_amount'], ['Amount', 'amount']], doc.lines);
      const details = { name: 'Details', columns: ['Field', 'Value'], rows: [['Number', doc.doc_no], ['Date', day(doc.doc_date)],
        [ui.party === 'customer' ? 'Customer' : 'Supplier', doc.party_name], ['GSTIN', doc.party_gstin], [ui.ref, doc.ref_no],
        ['Taxable Value', doc.subtotal], ['Extra Charges', doc.charges_total], ['Tax Before GST', doc.pre_tax_total], ['Tax', doc.tax_total], ['Other Tax', doc.other_tax_total], ['Round Off', doc.round_off], ['Total', doc.total]] };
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
    actions.push(deleteButton(`${ui.one} ${doc.doc_no}`, 'documents.delete', doc.id, () => listDocuments(type), 'danger'));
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
    h('div', { class: 'card wide-lines' }, datalist, allTaxes,
      h('table', { class: 'lines' }, h('thead', null, h('tr', null, COLS.map(([, label]) => h('th', null, label)), PICKERS[type] ? h('th', null, type === 'GR' ? 'PO' : 'Order') : null,
        ui.noPrice ? null : h('th', { class: 'n' }, 'Amount'), h('th'))), tbody),
      h('button', { type: 'button', class: 'small', style: 'margin-top:8px', onclick: () => { addRow({}); recalc(); } }, '+ Add item'),
      totals),
    chargesBox?.element, tablesBox?.element,
    h('div', { class: 'card' }, bottom));

  if (picker) form.firstChild.after(picker);
  const returned = doc.returns?.length ? returnsCard(doc, () => editDocument(type, { id: doc.id })) : null;
  show(h('div', { class: 'bar' }, h('h1', null, `${doc.id ? '' : 'New '}${doc.service ? 'Service ' : ''}${ui.one}${doc.id ? ` ${doc.doc_no}` : ''}`), actions),
    summary ? h('p', { class: 'muted' }, summary) : [],
    partySwitch ? h('div', { class: 'bar' }, listOf(type) === 'GR' ? 'Received from a' : 'Deliver to a', partySwitch) : [], form);
  onShow.reopen = () => editDocument(type, doc.id ? { id: doc.id } : opts);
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
