'use strict';
const fs = require('node:fs');
const path = require('node:path');
const { money, fail } = require('./util');
const { barcodeSvg } = require('./barcode');
const { attachmentHtml } = require('./attachments');

// Used on printouts until a company logo is uploaded.
const APP_LOGO = `data:image/png;base64,${fs.readFileSync(path.join(__dirname, '..', 'renderer', 'logo.png')).toString('base64')}`;

const esc = (v) => String(v ?? '').replace(/[&<>"']/g, (c) => ({
  '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
}[c]));
const lines = (v) => esc(v).replace(/\r?\n/g, '<br>');
const inr = (n) => Number(n || 0).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const day = (iso) => (iso ? iso.split('-').reverse().join('-') : '');

const ONES = ['', 'One', 'Two', 'Three', 'Four', 'Five', 'Six', 'Seven', 'Eight', 'Nine', 'Ten', 'Eleven', 'Twelve',
  'Thirteen', 'Fourteen', 'Fifteen', 'Sixteen', 'Seventeen', 'Eighteen', 'Nineteen'];
const TENS = ['', '', 'Twenty', 'Thirty', 'Forty', 'Fifty', 'Sixty', 'Seventy', 'Eighty', 'Ninety'];
const two = (n) => (n < 20 ? ONES[n] : `${TENS[Math.floor(n / 10)]} ${ONES[n % 10]}`.trim());

// Indian system: crore, lakh, thousand.
function words(n) {
  if (n === 0) return 'Zero';
  const parts = [];
  if (n >= 1e7) { parts.push(`${words(Math.floor(n / 1e7))} Crore`); n %= 1e7; }
  if (n >= 1e5) { parts.push(`${two(Math.floor(n / 1e5))} Lakh`); n %= 1e5; }
  if (n >= 1e3) { parts.push(`${two(Math.floor(n / 1e3))} Thousand`); n %= 1e3; }
  if (n >= 100) { parts.push(`${ONES[Math.floor(n / 100)]} Hundred`); n %= 100; }
  if (n) parts.push(two(n));
  return parts.join(' ');
}

function amountInWords(amount) {
  const paise = Math.round(money(amount) * 100);
  const rupees = Math.floor(paise / 100);
  const rest = paise % 100;
  return `Rupees ${words(rupees)}${rest ? ` and ${two(rest)} Paise` : ''} Only`;
}

// What was typed, else the number of days; offers and orders spell the days out.
function paymentTerms({ doc_type, payment_terms: typed, payment_terms_days: days }) {
  if (typed) return typed;
  if (days === null || days === undefined) return '';
  if (!['QUOTE', 'ORDER', 'PI'].includes(doc_type) || !Number.isInteger(days)) return `${days} days`;
  return days ? `${words(days)} ${days === 1 ? 'day' : 'days'}` : 'Immediate';
}

const TITLES = {
  ENQ: 'ENQUIRY', QUOTE: 'QUOTATION', ORDER: 'SALES ORDER', PO: 'PURCHASE ORDER', GR: 'GOODS RECEIPT NOTE',
  INVOICE: 'TAX INVOICE', CN: 'CREDIT NOTE', DN: 'DEBIT NOTE', SDN: 'DEBIT NOTE',
  DC: 'DELIVERY CHALLAN', SDC: 'DELIVERY CHALLAN', PI: 'PROFORMA INVOICE', CGR: 'GOODS RECEIPT NOTE',
};
const PARTY_LABEL = { PO: 'Supplier', GR: 'Received From', CGR: 'Received From', SDN: 'Supplier', DC: 'Deliver To', SDC: 'Deliver To' };
const REF_LABEL = {
  ENQ: "Customer's Enquiry Ref", QUOTE: 'Enquiry Ref', ORDER: 'Customer PO No', INVOICE: "Buyer's PO No", PO: "Supplier's Quote Ref",
  GR: 'Supplier Invoice No', CGR: "Customer's Ref No", DC: "Buyer's PO No", SDC: 'Reference', CN: 'Reference', DN: 'Reference', SDN: "Supplier's Ref",
};
const SOURCE_LABEL = {
  QUOTE: 'Our Enquiry No', ORDER: 'Quotation No', INVOICE: 'Order No', DC: 'Order No', GR: 'PO No', CN: 'Against Invoice', DN: 'Against Invoice', SDN: 'Against GR',
};

const CSS = `
@page { size: A4; margin: 12mm; }
* { box-sizing: border-box; }
body { font: 11px/1.45 "Segoe UI", Arial, sans-serif; color: #111; margin: 0; background: #fff; }
header { display: flex; gap: 14px; align-items: flex-start; border-bottom: 2px solid #111; padding-bottom: 8px; }
header img { max-height: 70px; max-width: 150px; }
header .logos { display: flex; gap: 8px; align-items: flex-start; flex: none; }
header .logos.many img { max-width: 100px; max-height: 70px; }
header .details { flex: 1; }
header .right { flex: none; display: flex; flex-direction: column; gap: 14px; align-items: flex-end; margin-left: 10px; }
.photos { display: flex; flex-wrap: wrap; gap: 4px; margin-top: 4px; }
.photos img { object-fit: contain; max-width: 100%; border: 1px solid #ccc; }
.free th, .free td { white-space: pre-wrap; }
header h1 { margin: 0 0 2px; font-size: 19px; }
header .code { text-align: center; font-size: 10px; font-weight: 600; letter-spacing: 1px; }
header .code svg { display: block; margin: 0 auto; height: 28px; }
h2 { text-align: center; font-size: 14px; letter-spacing: 2px; margin: 10px 0; }
.boxes { display: flex; border: 1px solid #555; }
.boxes > div { flex: 1; padding: 7px 9px; }
.boxes > div + div { border-left: 1px solid #555; }
table { width: 100%; border-collapse: collapse; margin-top: 8px; }
th, td { border: 1px solid #555; padding: 4px 6px; vertical-align: top; }
th { background: #eee; text-align: left; font-weight: 600; }
tr { page-break-inside: avoid; }
.n { text-align: right; white-space: nowrap; }
.meta td { border: 0; padding: 0 0 1px; }
.meta td:first-child { color: #555; width: 45%; }
.totals { width: 45%; margin-left: auto; }
.words { margin-top: 8px; font-weight: 600; }
.block { margin-top: 10px; page-break-inside: avoid; }
.sign { display: flex; justify-content: flex-end; margin-top: 18px; page-break-inside: avoid; }
.sign > div { text-align: center; min-width: 230px; }
.marks { height: 84px; display: flex; justify-content: center; align-items: center; gap: 10px; }
.marks img { max-height: 82px; max-width: 110px; }
.watermark { position: fixed; top: 40%; left: 12%; font-size: 90px; color: rgba(200,0,0,.18); transform: rotate(-25deg); }
`;

const page = (title, body) => `<!DOCTYPE html><html><head><meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; img-src data:">
<title>${esc(title)}</title><style>${CSS}</style></head><body>${body}</body></html>`;

// number: printed as a barcode at the top right, on documents.
function companyHeader({ company, images, logos }, number) {
  const address = [company.address, [company.city, company.state, company.pincode].filter(Boolean).join(', ')]
    .filter(Boolean).join('\n');
  const contact = [company.phone && `Phone: ${company.phone}`, company.email && `Email: ${company.email}`, company.website]
    .filter(Boolean).join('  |  ');
  const tax = [company.gstin && `GSTIN: ${company.gstin}`, company.pan && `PAN: ${company.pan}`].filter(Boolean).join('  |  ');
  // The company logo leads at the top left; further logos are added only when turned on in Settings.
  const extra = (side) => (logos?.enabled ? logos.list.filter((l) => l.position === side) : []).map((l) => `<img src="${l.data}" alt="logo">`).join('');
  const left = extra('left');
  const right = extra('right');
  const many = (side) => (logos?.enabled && logos.list.filter((l) => l.position === side).length + (side === 'left') > 1 ? 'many' : '');
  return `<header><div class="logos ${many('left')}"><img src="${images.logo || APP_LOGO}" alt="logo">${left}</div><div class="details">
    <h1>${esc(company.name || 'Set company details in Settings')}</h1>
    <div>${lines(address)}</div><div>${esc(contact)}</div><div><b>${esc(tax)}</b></div></div>
    <div class="right">${right ? `<div class="logos ${many('right')}">${right}</div>` : ''}
    ${number ? `<div class="code">${barcodeSvg(number)}${esc(number)}</div>` : ''}</div></header>`;
}

const metaTable = (rows) => `<table class="meta">${rows.filter(([, v]) => v !== null && v !== undefined && v !== '')
  .map(([k, v]) => `<tr><td>${esc(k)}</td><td><b>${esc(v)}</b></td></tr>`).join('')}</table>`;

// A document can be marked with or without them; otherwise the choice in Settings applies.
function signBlock({ company, images, options }, doc) {
  const seal = doc?.mark_seal ?? options.print_seal;
  const signature = doc?.mark_signature ?? options.print_signature;
  return `<div class="sign"><div><div>For <b>${esc(company.name)}</b></div><div class="marks">
    ${seal && images.seal ? `<img src="${images.seal}" alt="seal">` : ''}
    ${signature && images.signature ? `<img src="${images.signature}" alt="signature">` : ''}
    </div><div>${esc(company.signatory_name)}<br>Authorised Signatory</div></div></div>`;
}

// ack: advances received against a sales order, when the printout is the order acknowledgement.
function documentHtml(ctx, doc, ack) {
  const { company } = ctx;
  const priced = doc.doc_type !== 'ENQ'; // an enquiry has no prices
  const meta = [
    [`${{ GR: 'GR', PO: 'PO', CGR: 'GR', DC: 'Challan', SDC: 'Challan', INVOICE: 'Invoice', PI: 'Proforma', QUOTE: 'Quote', ORDER: 'Order' }[doc.doc_type] || 'Note'} No`,
      doc.revision ? `${doc.doc_no} (Rev ${doc.revision})` : doc.doc_no],
    ['Date', day(doc.doc_date)],
    [{ DC: 'Delivery Challan No', ORDER: 'Order No' }[doc.source_type] || SOURCE_LABEL[doc.doc_type] || 'Quotation No', doc.source_no],
    [REF_LABEL[doc.doc_type], doc.ref_no], ['Ref Date', day(doc.ref_date)],
    [{ QUOTE: 'Valid Until', ENQ: 'Reply By', ORDER: 'Requested Date' }[doc.doc_type] || (doc.returnable ? 'Expected Return' : 'Due Date'), day(doc.due_date)],
    ['Delivery Terms', doc.delivery_terms], ['Payment Terms', paymentTerms(doc)], ['Dispatched Through', doc.dispatch_through],
    ['Destination', doc.destination], ['E-way Bill No', doc.eway_bill_no],
  ].filter(([k]) => k);
  // An enquiry only names who asked.
  const party = doc.doc_type === 'ENQ' ? `<div><div>From</div><b>${esc(doc.party_name)}</b></div>` : `<div><div>${esc(PARTY_LABEL[doc.doc_type] || 'Bill To')}</div><b>${esc(doc.party_name)}</b>
    <div>${lines(doc.party_address)}</div>
    ${doc.party_state ? `<div>State: ${esc(doc.party_state)} ${doc.party_state_code ? `(${esc(doc.party_state_code)})` : ''}</div>` : ''}
    ${doc.party_gstin ? `<div>GSTIN: ${esc(doc.party_gstin)}</div>` : ''}
    ${doc.party_contact ? `<div>Kind Attn: ${esc(doc.party_contact)}</div>` : ''}
    ${doc.ship_address ? `<div style="margin-top:5px">Ship To:<br>${lines(doc.ship_address)}</div>` : ''}</div>`;

  const hasDiscount = doc.lines.some((l) => l.discount_pct);
  const isQuote = doc.doc_type === 'QUOTE';
  const hasRemarks = isQuote && doc.lines.some((l) => l.remarks);
  const showHsn = priced && !isQuote;
  // Names of the taxes as set up in Settings.
  const gstName = (rate) => (rate ? (ctx.taxes || []).find((t) => t.type === 'gst' && t.rate === rate)?.name || `GST ${rate}%` : '-');
  // Quantity rows of one item share its number, description and picture.
  const groups = [];
  doc.lines.forEach((l) => {
    const last = groups[groups.length - 1];
    if (l.same_item && last && last[0].part_id === l.part_id) last.push(l);
    else groups.push([l]);
  });
  const photoWidth = ctx.options.photo_mm;
  const photos = (l) => (doc.photos?.[l.part_id]?.length
    ? `<div class="photos">${doc.photos[l.part_id].map((src) => `<img src="${src}" alt="item" style="width:${photoWidth}mm;height:${photoWidth * 0.75}mm">`).join('')}</div>` : '');
  const items = groups.map((group, i) => group.map((l, j) => `<tr>
    ${j ? '' : `<td class="n" rowspan="${group.length}">${i + 1}</td>
    <td rowspan="${group.length}">${l.part_no ? `<b>${esc(l.part_no)}</b><br>` : ''}${lines(l.description)}${l.po_no ? `<br>PO: ${esc(l.po_no)}` : ''}${l.remarks && !hasRemarks ? `<br><i>${lines(l.remarks)}</i>` : ''}${photos(l)}</td>`}
    ${showHsn ? `<td>${esc(l.hsn)}</td>` : ''}<td class="n">${l.qty}</td><td>${esc(l.uom)}</td>
    ${priced ? `<td class="n">${inr(l.rate)}</td>${hasDiscount ? `<td class="n">${l.discount_pct || ''}</td>` : ''}
    <td>${esc(gstName(l.tax_percent))}${l.tax2_name ? `<br>${esc(l.tax2_name)} ${l.tax2_percent}%` : ''}</td><td class="n">${inr(l.taxable)}</td>` : ''}
    ${hasRemarks ? `<td>${lines(l.remarks)}</td>` : ''}</tr>`).join('')).join('');

  const cgst = money(doc.tax_total / 2);
  const others = new Map();
  doc.lines.forEach((l) => { if (l.tax2_name) others.set(l.tax2_name, money((others.get(l.tax2_name) || 0) + l.tax2_amount)); });
  const totals = [['Taxable Value', doc.subtotal],
    ...(doc.charges || []).map((c) => [c.description, c.amount]),
    ...(doc.pre_tax_total ? [[`${doc.pre_tax_name} ${doc.pre_tax_percent}%`, doc.pre_tax_total]] : []),
    ...(!doc.tax_total ? [] : doc.inter_state ? [['IGST', doc.tax_total]] : [['CGST', cgst], ['SGST', money(doc.tax_total - cgst)]]),
    ...others,
    ...(doc.round_off ? [['Round Off', doc.round_off]] : [])];
  // A quotation of alternative quantities has no single total to add up to.
  const summed = priced && !doc.price_options;
  const free = (doc.extra_tables || []).map((t) => `<div class="block">${t.title ? `<b>${esc(t.title)}</b>` : ''}<table class="free">
    ${t.rows.map((row, r) => `<tr>${row.map((c) => (r ? `<td>${esc(c)}</td>` : `<th>${esc(c)}</th>`)).join('')}</tr>`).join('')}</table></div>`).join('');

  const byHsn = new Map();
  doc.lines.forEach((l) => {
    const key = `${l.hsn || '-'}|${l.tax_percent}`;
    const g = byHsn.get(key) || { hsn: l.hsn || '-', rate: l.tax_percent, taxable: 0, tax: 0 };
    g.taxable += l.taxable * (1 + (doc.pre_tax_percent || 0) / 100); g.tax += l.tax_amount; byHsn.set(key, g);
  });
  const hsn = ['INVOICE', 'PI', 'CN', 'DN'].includes(doc.doc_type) ? `<table class="block">
    <tr><th>HSN/SAC</th><th class="n">Tax Rate</th><th class="n">Taxable Value</th><th class="n">Tax Amount</th></tr>
    ${[...byHsn.values()].map((g) => `<tr><td>${esc(g.hsn)}</td><td class="n">${g.rate}%</td>
      <td class="n">${inr(g.taxable)}</td><td class="n">${inr(g.tax)}</td></tr>`).join('')}</table>` : '';

  const bank = (['INVOICE', 'PI', 'QUOTE', 'DN'].includes(doc.doc_type) || ack) && company.bank_account
    ? `<div class="block"><b>Bank Details</b><br>${[['Account Name', company.bank_holder], ['Bank', company.bank_name],
      ['Branch', company.bank_branch], ['A/c No', company.bank_account], ['IFSC', company.bank_ifsc]]
      .filter(([, v]) => v).map(([k, v]) => `${k}: ${esc(v)}`).join('<br>')}</div>` : '';

  // Order acknowledgement: what the customer has paid in advance, and what is still to pay.
  const received = ack ? `<table class="block"><tr><th colspan="5">Payment status</th></tr>
    ${ack.rows.length ? `<tr><th>Advance No</th><th>Date</th><th>Mode</th><th>Reference</th><th class="n">Received (INR)</th></tr>
    ${ack.rows.map((a) => `<tr><td>${esc(a.adv_no)}</td><td>${day(a.adv_date)}</td><td>${esc(a.mode)}</td><td>${esc(a.txn_ref)}</td>
      <td class="n">${inr(a.held)}</td></tr>`).join('')}`
    : '<tr><td colspan="5">No advance received yet.</td></tr>'}
    <tr><td colspan="4">Order value</td><td class="n">${inr(doc.total)}</td></tr>
    <tr><td colspan="4">Advance received</td><td class="n">${inr(ack.paid)}</td></tr>
    <tr><th colspan="4">Balance pending</th><th class="n">${inr(ack.pending)}</th></tr></table>` : '';
  const heading = ack ? 'ORDER ACKNOWLEDGEMENT' : doc.service && doc.doc_type === 'PO' ? 'SERVICE PURCHASE ORDER' : doc.service && doc.doc_type === 'GR' ? 'SERVICE BILL' : doc.returnable ? 'RETURNABLE DELIVERY CHALLAN' : TITLES[doc.doc_type];
  return page(`${heading} ${doc.doc_no}`, `
    ${doc.status !== 'active' ? `<div class="watermark">${esc(doc.status.toUpperCase())}</div>` : ''}
    ${companyHeader(ctx, doc.doc_no)}<h2>${heading}</h2>
    ${doc.subject ? `<div style="margin-bottom:6px"><b>${doc.doc_type === 'ENQ' ? 'Requirement' : 'Subject'}:</b> ${esc(doc.subject)}</div>` : ''}
    ${ack ? '<p>Thank you for your order. We acknowledge it as detailed below.</p>' : ''}
    <div class="boxes">${party}<div>${metaTable(meta)}</div></div>
    <table><thead><tr><th class="n">#</th><th>Description</th>${showHsn ? '<th>HSN</th>' : ''}<th class="n">Qty</th><th>UoM</th>
      ${priced ? `<th class="n">Rate</th>${hasDiscount ? '<th class="n">Disc %</th>' : ''}<th>Tax</th><th class="n">Amount</th>` : ''}${hasRemarks ? '<th>Remarks</th>' : ''}</tr></thead>
      <tbody>${items}</tbody></table>
    ${summed ? `<table class="totals">${totals.map(([k, v]) => `<tr><td>${esc(k)}</td><td class="n">${inr(v)}</td></tr>`).join('')}
      <tr><th>Total (INR)</th><th class="n">${inr(doc.total)}</th></tr>
      ${doc.advance ? `<tr><td>Less: advance adjusted</td><td class="n">${inr(doc.advance)}</td></tr>
      <tr><th>Balance due</th><th class="n">${inr(doc.balance)}</th></tr>` : ''}</table>
    <div class="words">${esc(amountInWords(doc.total))}</div>` : ''}
    ${priced && doc.price_options ? '<p><i>Each quantity is a separate price option. Taxes are extra as shown.</i></p>' : ''}
    ${free}${received}${ack ? '' : hsn}
    ${doc.notes ? `<div class="block"><b>Remarks</b><br>${lines(doc.notes)}</div>` : ''}
    ${doc.terms && priced ? `<div class="block"><b>Terms &amp; Conditions</b><br>${lines(doc.terms)}</div>` : ''}
    ${bank}${priced ? signBlock(ctx, doc) : ''}`);
}

function paymentHtml(ctx, pay, doc) {
  const incoming = pay.direction === 'IN';
  const title = incoming ? 'PAYMENT RECEIPT' : 'PAYMENT VOUCHER';
  const gross = money(pay.amount + pay.tds + pay.other_deduction);
  return page(`${title} ${pay.pay_no}`, `
    ${pay.status !== 'active' ? '<div class="watermark">CANCELLED</div>' : ''}
    ${companyHeader(ctx, pay.pay_no)}<h2>${title}</h2>
    <div class="boxes"><div>${incoming ? 'Received from' : 'Paid to'}<br><b>${esc(doc.party_name)}</b>
      <div>${lines(doc.party_address)}</div></div>
      <div>${metaTable([['No', pay.pay_no], ['Date', day(pay.pay_date)], ['Mode', pay.mode], ['Transaction ID', pay.txn_ref]])}</div></div>
    <table><tr><th>Particulars</th><th class="n">Amount (INR)</th></tr>
      <tr><td>Against ${esc(doc.doc_no)} dated ${day(doc.doc_date)}</td><td class="n">${inr(pay.amount)}</td></tr>
      ${pay.deductions ? JSON.parse(pay.deductions).map((d) => `<tr><td>${esc(d.name)} @ ${d.rate}% on ${inr(d.base)}</td><td class="n">${inr(d.amount)}</td></tr>`).join('')
    : pay.tds ? `<tr><td>TDS</td><td class="n">${inr(pay.tds)}</td></tr>` : ''}
      ${pay.other_deduction ? `<tr><td>Other deductions</td><td class="n">${inr(pay.other_deduction)}</td></tr>` : ''}
      <tr><th>Total settled</th><th class="n">${inr(gross)}</th></tr></table>
    <div class="words">${incoming ? 'Received' : 'Paid'}: ${esc(amountInWords(pay.amount))}</div>
    ${pay.remarks ? `<div class="block"><b>Note</b><br>${lines(pay.remarks)}</div>` : ''}
    ${signBlock(ctx)}`);
}

function advanceHtml(ctx, adv) {
  const incoming = adv.direction === 'IN';
  const title = incoming ? 'ADVANCE RECEIPT' : 'ADVANCE PAYMENT VOUCHER';
  return page(`${title} ${adv.adv_no}`, `
    ${adv.status !== 'active' ? '<div class="watermark">CANCELLED</div>' : ''}
    ${companyHeader(ctx, adv.adv_no)}<h2>${title}</h2>
    <div class="boxes"><div>${incoming ? 'Received from' : 'Paid to'}<br><b>${esc(adv.party_name)}</b></div>
      <div>${metaTable([['No', adv.adv_no], ['Date', day(adv.adv_date)], ['Mode', adv.mode], ['Transaction ID', adv.txn_ref],
    [incoming ? 'Sales Order' : 'PO No', adv.order_no]])}</div></div>
    <table><tr><th>Particulars</th><th class="n">Amount (INR)</th></tr>
      <tr><td>Advance</td><td class="n">${inr(adv.amount)}</td></tr>
      ${adv.tds ? `<tr><td>TDS</td><td class="n">${inr(adv.tds)}</td></tr>` : ''}
      <tr><th>Total advance</th><th class="n">${inr(adv.gross)}</th></tr></table>
    <div class="words">${incoming ? 'Received' : 'Paid'}: ${esc(amountInWords(adv.amount))}</div>
    ${adv.remarks ? `<div class="block"><b>Note</b><br>${lines(adv.remarks)}</div>` : ''}
    ${signBlock(ctx)}`);
}

function statementHtml(ctx, s, from, to) {
  const bal = (v) => `${inr(Math.abs(v))} ${v >= 0 ? 'Dr' : 'Cr'}`;
  return page(`Statement ${s.ledger.name}`, `${companyHeader(ctx)}<h2>LEDGER STATEMENT</h2>
    <div><b>${esc(s.ledger.name)}</b> ${from || to ? `&nbsp; ${day(from) || 'start'} to ${day(to) || 'today'}` : ''}</div>
    <table><thead><tr><th>Date</th><th>Voucher</th><th>Type</th><th>Narration</th><th class="n">Debit</th>
      <th class="n">Credit</th><th class="n">Balance</th></tr></thead><tbody>
    <tr><td colspan="6">Opening balance</td><td class="n">${bal(s.opening)}</td></tr>
    ${s.rows.map((r) => `<tr><td>${day(r.voucher_date)}</td><td>${esc(r.voucher_no)}</td><td>${esc(r.voucher_type)}</td>
      <td>${esc(r.narration)}</td><td class="n">${r.dr ? inr(r.dr) : ''}</td><td class="n">${r.cr ? inr(r.cr) : ''}</td>
      <td class="n">${bal(r.balance)}</td></tr>`).join('')}
    <tr><th colspan="6">Closing balance</th><th class="n">${bal(s.closing)}</th></tr></tbody></table>`);
}

function reportHtml(ctx, r) {
  const cell = (v, i, tag) => {
    const num = r.columns[i].num;
    return `<${tag} class="${num ? 'n' : ''}" style="white-space:pre-wrap">${num && !r.columns[i].qty && typeof v === 'number' ? inr(v) : esc(v)}</${tag}>`;
  };
  return page(r.title, `${companyHeader(ctx)}<h2>${esc(r.title.toUpperCase())}</h2><div>${esc(r.period)}</div>
    <table><thead><tr>${r.columns.map((c, i) => `<th class="${c.num ? 'n' : ''}">${esc(c.label)}</th>`).join('')}</tr></thead>
    <tbody>${r.rows.map((row) => {
    const cells = Array.isArray(row) ? row : row.cells;
    return `<tr>${cells.map((v, i) => cell(v, i, row.bold ? 'th' : 'td')).join('')}</tr>`;
  }).join('')}</tbody></table>
    ${r.note ? `<div class="block">${esc(r.note)}</div>` : ''}`);
}

// Pictures kept in the item master, for the items of a quotation.
function itemPhotos(db, docLines) {
  const read = db.prepare('SELECT name, data FROM attachments WHERE part_id=? ORDER BY id');
  const photos = {};
  docLines.filter((l) => l.part_id && !photos[l.part_id]).forEach((l) => {
    photos[l.part_id] = read.all(l.part_id).filter((a) => /\.(png|jpe?g|webp)$/i.test(a.name)).map((a) => {
      const type = a.name.split('.').pop().toLowerCase().replace('jpg', 'jpeg');
      return `data:image/${type};base64,${Buffer.from(a.data).toString('base64')}`;
    });
  });
  return photos;
}

// Returns { html, name } for anything printable.
function services(db) {
  const settings = require('./settings')(db);
  const documents = require('./documents')(db);
  const ledger = require('./ledger')(db);
  const reports = require('./reports')(db);
  const build = ({ kind, id, from, to, key, status, party_id }) => {
      if (kind === 'attachment') {
        const file = require('./attachments')(db)['attachments.file']({ id });
        return { html: attachmentHtml(file), name: file.name.replace(/\.\w+$/, '') };
      }
      const ctx = settings['settings.get']();
      if (kind === 'report') {
        const report = reports['reports.run']({ key, from, to, status, party_id });
        // Wide reports start in landscape.
        return { html: reportHtml(ctx, report), name: `${report.title} ${report.period}`, key: `report-${key}`, wide: report.columns.length > 7 };
      }
      if (kind === 'advance') {
        const adv = require('./advances')(db)['advances.list']().find((a) => a.id === id) || fail('Advance not found');
        return { html: advanceHtml(ctx, adv), name: adv.adv_no, key: 'advance' };
      }
      if (kind === 'payment') {
        const pay = db.prepare('SELECT * FROM payments WHERE id=?').get(id) || fail('Payment not found');
        return { html: paymentHtml(ctx, pay, documents['documents.get']({ id: pay.doc_id })), name: pay.pay_no, key: 'payment' };
      }
      if (kind === 'statement') {
        const s = ledger['ledger.statement']({ id, from, to });
        return { html: statementHtml(ctx, s, from, to), name: `Statement ${s.ledger.name}`, key: 'statement' };
      }
      const doc = documents['documents.get']({ id });
      if (kind === 'ack') {
        if (doc.doc_type !== 'ORDER') fail('An acknowledgement is printed from a sales order');
        return { html: documentHtml(ctx, doc, require('./documents').orderAdvances(db, doc)), name: `Acknowledgement ${doc.doc_no}`, key: 'ack' };
      }
      if (doc.doc_type === 'QUOTE' && ctx.options.quote_photos) doc.photos = itemPhotos(db, doc.lines);
      return { html: documentHtml(ctx, doc), name: doc.doc_no, key: doc.doc_type };
  };
  return {
    'print.build': (args) => {
      const { wide, ...out } = build(args);
      if (!out.key) return out; // attached files keep their own layout
      const chosen = settings['settings.get']().options.orientation?.[out.key];
      out.landscape = chosen ? chosen === 'landscape' : !!wide;
      out.html = out.html.replace('</head>', `<style>@page { size: A4 ${out.landscape ? 'landscape' : 'portrait'}; }</style></head>`);
      return out;
    },
  };
}

module.exports = services;
Object.assign(module.exports, { amountInWords });
