'use strict';
// Accounts > Advances: receive from customers, pay to suppliers, adjust against bills, refund.

async function newAdvance(direction, preset, done, entry) {
  const customer = direction === 'IN';
  const [parties, orders] = await Promise.all([
    api('masters.list', { kind: customer ? 'customers' : 'suppliers' }), api('documents.list', { type: customer ? 'ORDER' : 'PO' })]);
  const partyId = entry ? entry[customer ? 'customer_id' : 'supplier_id'] : preset?.party_id;
  const active = parties.filter((p) => p.active || p.id === partyId);
  if (!active.length) { toast(`Add a ${customer ? 'customer' : 'supplier'} first`, 'error'); return; }
  const partyKey = customer ? 'customer_id' : 'supplier_id';
  const body = h('div', { class: 'grid' },
    field({ name: 'party_id', label: customer ? 'Customer' : 'Supplier', type: 'select', cls: 'wide', options: active.map((p) => [p.id, p.name]) }, partyId),
    field({ name: 'ref_doc_id', label: customer ? 'Against sales order (optional)' : 'Against PO (optional)', type: 'select', cls: 'wide', options: [['', '—']] }),
    field({ name: 'adv_date', label: 'Date', type: 'date' }, entry?.adv_date || today()),
    field({ name: 'amount', label: 'Amount', type: 'number' }, entry?.amount),
    field({ name: 'tds', label: 'TDS deducted', type: 'number' }, entry?.tds ?? 0),
    field({ name: 'mode', label: 'Mode of Payment', type: 'select', options: MODES.map((m) => [m, m]) }, entry?.mode),
    field({ name: 'txn_ref', label: 'Transaction / Cheque No' }, entry?.txn_ref),
    field({ name: 'remarks', label: 'Note', cls: 'wide' }, entry?.remarks));
  const party = body.querySelector('[name="party_id"]');
  const order = body.querySelector('[name="ref_doc_id"]');
  const fill = () => {
    order.replaceChildren(h('option', { value: '' }, '—'), ...orders.filter((o) => o.status === 'active' && String(o[partyKey]) === party.value)
      .map((o) => h('option', { value: o.id }, `${o.doc_no} — ${inr(o.total)}`)));
  };
  party.addEventListener('change', fill);
  fill();
  const orderId = entry ? entry.ref_doc_id : preset?.ref_doc_id;
  if (orderId) order.value = String(orderId);
  modal(`${entry ? `Edit ${entry.adv_no} — ` : ''}${customer ? 'Advance received from customer' : 'Advance paid to supplier'}`, body, async (v) => {
    const saved = await api('advances.save', { ...v, id: entry?.id, direction, party_id: Number(v.party_id), ref_doc_id: Number(v.ref_doc_id) || null });
    toast(`${saved.adv_no} saved`);
    done();
  });
}

// Adjust one advance against one bill. Either side may be chosen beforehand.
async function adjustAdvance({ advance, doc }, done) {
  const advances = advance ? [advance] : await api('advances.available', { doc_id: doc.id });
  let bills = [];
  if (!doc) {
    const wanted = advance.direction === 'IN' ? 'INVOICE' : 'GR';
    const key = advance.direction === 'IN' ? 'customer_id' : 'supplier_id';
    const rows = await api('documents.list', { type: wanted });
    bills = rows.filter((r) => r.status === 'active' && r[key] === advance[key] && r.balance > 0);
    if (!bills.length) { toast(`${advance.party_name} has no ${wanted === 'INVOICE' ? 'invoice' : 'goods receipt'} with a balance`, 'error'); return; }
  }
  if (!advances.length) { toast('No unused advance for this party', 'error'); return; }
  const body = h('div', { class: 'grid' },
    doc ? h('div', { class: 'full' }, `${doc.doc_no} — ${doc.party_name} — due ₹ ${inr(doc.balance)}`)
      : field({ name: 'doc_id', label: 'Against', type: 'select', cls: 'full', options: bills.map((b) => [b.id, `${b.doc_no} — due ${inr(b.balance)}`]) }),
    field({ name: 'adv_id', label: 'Advance', type: 'select', cls: 'full', options: advances.map((a) => [a.id, `${a.adv_no} — unused ${inr(a.unused)}`]) }),
    field({ name: 'use_date', label: 'Date', type: 'date' }, today()),
    field({ name: 'amount', label: 'Amount to adjust', type: 'number' }));
  const suggest = () => {
    const chosen = advances.find((a) => String(a.id) === body.querySelector('[name="adv_id"]').value);
    const bill = doc || bills.find((b) => String(b.id) === body.querySelector('[name="doc_id"]').value);
    body.querySelector('[name="amount"]').value = Math.min(chosen.unused, bill.balance);
  };
  body.querySelectorAll('select').forEach((s) => s.addEventListener('change', suggest));
  suggest();
  modal('Adjust advance', body, async (v) => {
    await api('advances.adjust', { id: Number(v.adv_id), doc_id: doc ? doc.id : Number(v.doc_id), amount: v.amount, use_date: v.use_date });
    toast('Advance adjusted');
    done();
  }, 'Adjust');
}

function refundAdvance(advance, done) {
  const body = h('div', { class: 'grid' },
    h('div', { class: 'full' }, `${advance.adv_no} — ${advance.party_name} — unused ₹ ${inr(advance.unused)}`),
    field({ name: 'use_date', label: 'Date', type: 'date' }, today()),
    field({ name: 'amount', label: 'Refund amount', type: 'number' }, advance.unused),
    field({ name: 'mode', label: 'Mode of Payment', type: 'select', options: MODES.map((m) => [m, m]) }),
    field({ name: 'txn_ref', label: 'Transaction / Cheque No' }));
  modal(advance.direction === 'IN' ? 'Refund to customer' : 'Refund from supplier', body, async (v) => {
    await api('advances.refund', { ...v, id: advance.id });
    toast('Refund recorded');
    done();
  });
}

async function advanceHistory(advance, done) {
  const uses = await api('advances.uses', { id: advance.id });
  const dlg = modal(`${advance.adv_no} — how it was used`, h('div', null, table([['Date', (u) => day(u.use_date)],
    ['Type', (u) => (u.kind === 'adjust' ? 'Adjusted' : 'Refunded')], ['Against', (u) => u.doc_no || u.mode], ['Amount', (u) => inr(u.amount), 'n'],
    ['', (u) => h('button', { type: 'button', class: 'small', onclick: async () => {
      if (!(await confirmAction(u.kind === 'adjust' ? `Take back ${inr(u.amount)} from ${u.doc_no}?` : 'Cancel this refund?', 'Undo'))) return;
      await api('advances.undo', { id: u.id });
      dlg.remove();
      done();
    } }, 'Undo'), 'n']], uses, null, 'Not used yet.')), null);
}

VIEWS.advances = async () => {
  const rows = await api('advances.list');
  const holder = h('div');
  let query = '';
  const type = h('select', { 'aria-label': 'Advance type', style: 'width:auto', onchange: () => draw() },
    [['', 'Customers and suppliers'], ['IN', 'From customers'], ['OUT', 'To suppliers']].map(([v, t]) => h('option', { value: v }, t)));
  const visible = () => rows.filter((r) => matches(r, query) && (!type.value || r.direction === type.value));
  const small = (label, onclick, cls = 'small') => h('button', { class: cls, onclick: (e) => { e.stopPropagation(); onclick(); } }, label);
  const draw = () => holder.replaceChildren(table([['Number', 'adv_no'], ['Date', (r) => day(r.adv_date)],
    ['Type', (r) => (r.direction === 'IN' ? 'Received' : 'Paid')], ['Party', 'party_name'], ['Order / PO', 'order_no'],
    ['Advance', (r) => inr(r.gross), 'n'], ['Adjusted', (r) => inr(r.adjusted), 'n'], ['Refunded', (r) => inr(r.refunded), 'n'],
    ['Unused', (r) => (r.status === 'active' ? inr(r.unused) : badge('Cancelled')), 'n'],
    ['', (r) => [
      r.unused > 0 ? [small('Adjust', () => adjustAdvance({ advance: r }, VIEWS.advances)), ' ', small('Refund', () => refundAdvance(r, VIEWS.advances)), ' '] : null,
      small('Print', () => preview({ kind: 'advance', id: r.id })), ' ',
      r.status === 'active' ? [small('Edit', () => newAdvance(r.direction, null, VIEWS.advances, r)), ' '] : null,
      r.status === 'active' && !r.adjusted && !r.refunded ? small('Cancel', async () => {
        if (!(await confirmAction(`Cancel advance ${r.adv_no}?`, 'Cancel advance'))) return;
        await api('advances.cancel', { id: r.id });
        VIEWS.advances();
      }, 'small danger') : null], 'n']], visible(), (r) => advanceHistory(r, VIEWS.advances)));
  draw();
  const total = (d) => inr(rows.filter((r) => r.direction === d).reduce((s, r) => s + r.unused, 0));
  show(h('div', { class: 'bar' }, h('h1', null, 'Advances'), type, searchBox((q) => { query = q; draw(); }),
    excelButton('Advances', () => sheet('Advances', [['Number', 'adv_no'], ['Date', (r) => day(r.adv_date)],
      ['Type', (r) => (r.direction === 'IN' ? 'Received' : 'Paid')], ['Party', 'party_name'], ['Order / PO', 'order_no'], ['Mode', 'mode'],
      ['Amount', 'amount'], ['TDS', 'tds'], ['Adjusted', 'adjusted'], ['Refunded', 'refunded'], ['Unused', 'unused'], ['Status', 'status']], visible())),
    h('button', { class: 'primary', onclick: () => newAdvance('IN', null, VIEWS.advances) }, 'Receive from customer'),
    h('button', { class: 'primary', onclick: () => newAdvance('OUT', null, VIEWS.advances) }, 'Pay to supplier')),
  h('p', { class: 'muted' }, `Unused: ₹ ${total('IN')} received from customers, ₹ ${total('OUT')} paid to suppliers. Click a row to see or undo adjustments.`),
  holder);
};
