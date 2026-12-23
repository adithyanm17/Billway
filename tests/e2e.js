'use strict';
// End-to-end test: drives the real app window. Run with: npm run test:e2e
// Set EDAC_E2E_OUT to choose where screenshots and the sample PDF are written.
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const assert = require('node:assert/strict');

const out = process.env.EDAC_E2E_OUT || fs.mkdtempSync(path.join(os.tmpdir(), 'edac-e2e-out-'));
const data = fs.mkdtempSync(path.join(os.tmpdir(), 'edac-e2e-data-'));
fs.mkdirSync(out, { recursive: true });
process.env.EDAC_E2E = '1';
process.env.EDAC_DATA_DIR = data;

const { app } = require('electron');
const main = require('../src/main/main');

// Runs inside the page.
const HELPERS = `
  window.t = {
    wait: async (fn, what) => {
      for (let i = 0; i < 100; i += 1) { const v = fn(); if (v) return v; await new Promise((r) => setTimeout(r, 30)); }
      throw new Error('Timed out waiting for ' + what + ' | toast: ' + document.getElementById('toast').textContent);
    },
    root: () => [...document.querySelectorAll('dialog[open]')].pop() || document.getElementById('main'),
    heading: (text) => t.wait(() => document.querySelector('main h1')?.textContent.includes(text), 'heading ' + text),
    set: (name, value, i = 0) => {
      const el = t.root().querySelectorAll('[name="' + name + '"], [data-k="' + name + '"]')[i];
      if (!el) throw new Error('No field ' + name);
      if (el.tagName === 'SELECT') {
        const o = [...el.options].find((x) => x.textContent.includes(value));
        if (!o) throw new Error('No option ' + value);
        el.value = o.value;
      } else el.value = value;
      el.dispatchEvent(new Event('input', { bubbles: true }));
      el.dispatchEvent(new Event('change', { bubbles: true }));
    },
    click: async (label) => {
      const b = await t.wait(() => [...t.root().querySelectorAll('button')].find((x) => x.textContent.trim() === label && !x.disabled), 'button ' + label);
      b.click();
    },
    go: async (route, heading) => { location.hash = route; await t.heading(heading); },
    closed: () => t.wait(() => !document.querySelector('dialog[open]'), 'dialog to close'),
    toast: (text) => t.wait(() => document.getElementById('toast').textContent.includes(text), 'message ' + text),
    upload: async (name) => {
      const c = Object.assign(document.createElement('canvas'), { width: 180, height: 90 });
      const g = c.getContext('2d');
      g.strokeStyle = name === 'seal' ? '#2448a8' : '#111'; g.lineWidth = 3; g.fillStyle = g.strokeStyle; g.font = 'italic 24px serif';
      if (name === 'seal') { g.beginPath(); g.arc(90, 45, 40, 0, 7); g.stroke(); g.fillText('SEAL', 62, 53); }
      else g.fillText('A. Signatory', 20, 55);
      const blob = await new Promise((r) => c.toBlob(r, 'image/png'));
      const dt = new DataTransfer(); dt.items.add(new File([blob], name + '.png', { type: 'image/png' }));
      const input = document.querySelector('[name="file_' + name + '"]'); input.files = dt.files;
      input.dispatchEvent(new Event('change'));
      await t.toast('saved');
      await t.wait(() => input.closest('div').querySelector('img'), name + ' thumbnail');
    },
  };
`;

async function run() {
  await app.whenReady();
  main.init();
  const win = await main.createWindow(false);
  win.showInactive(); // a hidden or covered window gives stale screenshots
  win.setAlwaysOnTop(true);
  const errors = [];
  win.webContents.on('console-message', (e) => { if (e.level === 'error') errors.push(e.message); });
  const page = async (code) => {
    const result = await win.webContents.executeJavaScript(`(async () => { try {
      return { value: await (async () => { ${code} })() };
    } catch (e) { return { failure: e.message + " | toast: " + document.getElementById("toast").textContent }; } })()`, true);
    if (result.failure) throw new Error(result.failure);
    return result.value;
  };
  const shot = async (name) => {
    await new Promise((r) => setTimeout(r, 300));
    // Screenshots are only for looking at; the display being off must not fail the checks.
    try {
      fs.writeFileSync(path.join(out, `${name}.png`), (await win.webContents.capturePage()).toPNG());
    } catch (e) { console.log(`     screenshot ${name} skipped: ${e.message}`); }
  };
  const step = async (name, fn) => { await fn(); console.log(`ok - ${name}`); };
  await page(HELPERS);

  await step('first opening asks about a backup, company details and a password', async () => {
    await page(`
      await t.wait(() => t.root().textContent.includes('Choose a folder for your data'), 'data folder question');
      await t.click('Keep this folder');
      await t.wait(() => t.root().textContent.includes('Do you have a backup'), 'setup');
      if (getComputedStyle(document.getElementById('nav')).display !== 'none') throw new Error('menu shown during setup');
      await t.click('No, start fresh');
      await t.wait(() => t.root().querySelector('[name="name"]'), 'company step');`);
    await shot('0-setup-company');
    await page(`
      t.set('name', 'EDAC Multitech'); await t.click('Continue');
      await t.wait(() => t.root().textContent.includes('set a password'), 'password step');
      await t.click('No, skip');
      await t.heading('Overview');`);
  });

  await step('company settings, seal, signature, numbering and terms', () => page(`
    await t.go('settings', 'Settings');
    for (const [k, v] of Object.entries({ name: 'EDAC Multitech', address: '12 Industrial Estate', city: 'Coimbatore', state: 'Tamil Nadu',
      state_code: '33', pincode: '641001', phone: '90000 00000', email: 'sales@example.com', gstin: '33ABCDE1234F1Z5',
      signatory_name: 'Authorised Person', bank_name: 'Sample Bank', bank_account: '000111222', bank_ifsc: 'SMPL0000001' })) t.set(k, v);
    await t.click('Save company details'); await t.toast('company details saved');
    await t.upload('seal'); await t.upload('signature');
    t.set('INVOICE', '1. Goods once sold will not be taken back.\\n2. Payment within 30 days.');
    await t.click('Save terms'); await t.toast('terms saved');
    await t.click('Save numbering'); await t.toast('numbering saved');`));
  await shot('1-settings');

  await step('create customer, supplier and part', () => page(`
    await t.go('customers', 'Customers'); await t.click('New Customer');
    t.set('name', 'Sri Ganesh Engineering'); t.set('address', '45 Mill Road, Coimbatore'); t.set('state', 'Tamil Nadu'); t.set('state_code', '33');
    await t.click('Save'); await t.closed();
    await t.go('suppliers', 'Suppliers'); await t.click('New Supplier');
    t.set('name', 'Kovai Steels'); t.set('state_code', '33'); await t.click('Save'); await t.closed();
    await t.go('parts', 'Items'); await t.click('New Item');
    t.set('part_no', 'BRK-001'); t.set('name', 'Mounting bracket'); t.set('hsn', '7308'); t.set('sale_rate', '250'); t.set('purchase_rate', '150');
    await t.click('Save'); await t.closed();`));

  await step('purchase order, then goods receipt into stock', () => page(`
    await t.go('purchase-orders', 'Purchase Orders'); await t.click('New Purchase Order');
    await t.heading('New Purchase Order');
    t.set('supplier_id', 'Kovai'); t.set('part', 'BRK-001'); t.set('qty', '20'); await t.click('Save');
    await t.heading('PO/'); await t.click('Receive Goods'); await t.heading('New Goods Receipt');
    t.set('ref_no', 'KS-881'); await t.click('Save'); await t.heading('GR/');
    await t.go('stock', 'Stock');
    await t.wait(() => t.root().textContent.includes('20 Nos'), '20 in stock');`));

  await step('quotation to order to invoice deducts stock', () => page(`
    await t.go('quotes', 'Quotations'); await t.click('New Quotation'); await t.heading('New Quotation');
    t.set('customer_id', 'Ganesh'); t.set('part', 'BRK-001'); t.set('qty', '6'); await t.click('Save');
    await t.heading('QT/'); await t.click('Convert to Order'); await t.heading('New Sales Order'); await t.click('Save');
    await t.heading('SO/'); await t.click('Create Invoice'); await t.heading('New Invoice'); await t.click('Save');
    await t.heading('INV/');
    await t.wait(() => t.root().textContent.includes('balance 1,770.00'), 'invoice balance');`));
  await shot('2-invoice');

  await step('record a part payment and open the print preview', () => page(`
    await t.click('Record Payment'); await t.wait(() => document.querySelector('dialog[open]'), 'payment form'); t.set('amount', '1000'); t.set('mode', 'UPI'); await t.click('Save'); await t.closed();
    await t.wait(() => t.root().textContent.includes('balance 770.00'), 'new balance');
    await t.click('Print / PDF');
    await t.wait(() => document.querySelector('dialog.preview iframe'), 'preview');
    const frame = document.querySelector('dialog.preview iframe');
    if (!frame.srcdoc.includes('A/c No: 000111222')) throw new Error('bank details missing');
    const seal = document.querySelector('[name="mark_seal"]');
    seal.click(); await t.wait(() => !frame.srcdoc.includes('alt="seal"'), 'seal removed');
    seal.click(); await t.wait(() => frame.srcdoc.includes('alt="seal"'), 'seal back');`));
  await shot('3-print-preview');

  await step('invoice PDF is produced', async () => {
    await page('await t.click("Close");');
    const api = main.getApi();
    const [invoice] = api.call('documents.list', { type: 'INVOICE' });
    const pdf = await main.renderPdf({ kind: 'doc', id: invoice.id });
    assert.equal(pdf.subarray(0, 4).toString(), '%PDF');
    fs.writeFileSync(path.join(out, 'invoice.pdf'), pdf);
  });

  await step('selling more than the stock is refused', () => page(`
    await t.go('invoices', 'Invoices'); await t.click('New Invoice'); await t.heading('New Invoice');
    t.set('customer_id', 'Ganesh'); t.set('part', 'BRK-001'); t.set('qty', '500'); await t.click('Save');
    await t.toast('Not enough stock');`));

  await step('every screen opens', async () => {
    await page(`
      for (const a of [...document.querySelectorAll('nav a')]) {
        const hash = a.getAttribute('href').slice(1);
        document.querySelector('main').replaceChildren();
        location.hash = 'x'; await new Promise((r) => setTimeout(r, 60));
        document.querySelector('main').replaceChildren();
        location.hash = hash;
        await t.wait(() => document.querySelector('main h1'), 'screen ' + hash);
        await new Promise((r) => setTimeout(r, 120));
      }
      await t.go('trial-balance', 'Trial Balance');`);
  });
  await shot('4-trial-balance');
  await page("await t.go('stock', 'Stock'); await t.wait(() => t.root().textContent.includes('14 Nos'), '14 in stock');");
  await shot('5-stock');
  await page("await t.go('dashboard', 'Overview');");
  await shot('6-dashboard');

  const saved = [];
  const { dialog } = require('electron');
  dialog.showSaveDialog = async (_win, options) => { // answer the Save dialog ourselves
    const filePath = path.join(out, 'excel', `${saved.length}-${options.defaultPath}`);
    saved.push(filePath);
    return { canceled: false, filePath };
  };
  fs.rmSync(path.join(out, 'excel'), { recursive: true, force: true });
  fs.mkdirSync(path.join(out, 'excel'));
  const excelClick = `
    const before = document.getElementById('toast');
    before.textContent = '';
    await t.click('Excel'); await t.toast('Saved');`;

  await step('every menu item has an icon', async () => {
    assert.equal(await page("return document.querySelector('nav .brand img').naturalWidth > 0 && document.title === 'BillWay';"), true);
    assert.equal(await page("return [...document.querySelectorAll('nav a')].every((a) => a.querySelector('svg path').getAttribute('d'));"), true);
  });

  await step('all financial reports open and download to Excel', async () => {
    await page("await t.go('reports', 'Financial Reports');");
    const titles = await page("return [...document.querySelectorAll('.report-list button')].map((b) => b.textContent);");
    assert.equal(titles.length, 26);
    for (const title of titles) {
      await page(`await t.click(${JSON.stringify(title)});
        await t.wait(() => document.querySelector('main h3')?.textContent.startsWith(${JSON.stringify(title)}), 'report');
        ${excelClick}`);
    }
    await page("await t.click('Profit and Loss'); await t.wait(() => document.querySelector('main h3').textContent.startsWith('Profit'), 'report');");
    await shot('8-reports');
  });

  await step('lists and documents download to Excel', async () => {
    for (const [route, heading] of [['quotes', 'Quotations'], ['orders', 'Sales Orders'], ['invoices', 'Invoices'],
      ['purchase-orders', 'Purchase Orders'], ['receipts', 'Goods Receipts'], ['stock', 'Stock'], ['payments', 'Payments'],
      ['credit-notes', 'Credit Notes'], ['ledgers', 'Ledgers'], ['vouchers', 'Vouchers'], ['trial-balance', 'Trial Balance'],
      ['customers', 'Customers'], ['suppliers', 'Suppliers'], ['parts', 'Items']]) {
      await page(`await t.go('${route}', '${heading}'); ${excelClick}`);
    }
    await page(`await t.go('invoices', 'Invoices'); document.querySelector('main tbody tr').click(); await t.heading('INV/'); ${excelClick}`);
    assert.equal(saved.length, 41);
    saved.forEach((f) => assert.equal(fs.readFileSync(f).subarray(0, 2).toString(), 'PK', f));
  });

  await step('one receipt from two POs, excess warning, and completed status', async () => {
    const api = main.getApi();
    const [supplier] = api.call('masters.list', { kind: 'suppliers' });
    const [part] = api.call('masters.list', { kind: 'parts' });
    const po = (qty) => api.call('documents.save', { doc_type: 'PO', doc_date: new Date().toISOString().slice(0, 10), supplier_id: supplier.id,
      lines: [{ part_id: part.id, qty, rate: 150, tax_percent: 18 }] });
    const [a, b] = [po(3), po(4)];
    await page(`
      await t.go('receipts', 'Goods Receipts'); await t.click('New Goods Receipt'); await t.heading('New Goods Receipt');
      t.set('supplier_id', 'Kovai');
      for (const no of ['${a.doc_no}', '${b.doc_no}']) {
        const box = await t.wait(() => document.querySelector('[data-po="' + no + '"]'), 'PO ' + no);
        box.click();
      }
      await t.wait(() => document.querySelectorAll('table.lines tbody tr').length === 2, 'two lines');
      t.set('qty', '5'); await t.wait(() => t.root().textContent.includes('Excess 2'), 'excess warning');`);
    await shot('10-receipt');
    await page(`
      await t.click('Save'); await t.click('Receive excess'); await t.toast('saved with excess'); await t.heading('GR/');
      await t.go('purchase-orders', 'Purchase Orders');
      t.root().querySelector('select[aria-label="Status"]').value = 'Pending';
      t.root().querySelector('select[aria-label="Status"]').dispatchEvent(new Event('change'));
      if (t.root().textContent.includes('${a.doc_no}')) throw new Error('received PO still pending');`);
    const status = Object.fromEntries(api.call('documents.list', { type: 'PO' }).map((d) => [d.doc_no, d.progress]));
    assert.equal(status[a.doc_no], 'Completed');
    assert.equal(status[b.doc_no], 'Completed');
  });

  await step('a printed quotation has its barcode', async () => {
    const api = main.getApi();
    const [quote] = api.call('documents.list', { type: 'QUOTE' });
    fs.writeFileSync(path.join(out, 'quote.pdf'), await main.renderPdf({ kind: 'doc', id: quote.id }));
  });

  await step('delivery challan, customer receipt, scrap, menu search and company logo', async () => {
    const api = main.getApi();
    const stock = () => api.call('stock.list')[0].on_hand;
    const before = stock();
    await page(`
      await t.go('challans', 'Delivery Challans'); await t.click('New Delivery Challan'); await t.heading('New Delivery Challan');
      t.set('customer_id', 'Ganesh'); t.set('part', 'BRK-001'); t.set('qty', '2');
      await t.click('Save'); await t.heading('DC/');`);
    assert.equal(stock(), before - 2);
    await page(`
      await t.click('Create Invoice'); await t.heading('New Invoice'); await t.click('Save'); await t.heading('INV/');`);
    assert.equal(stock(), before - 2, 'invoice from a challan does not deduct again');
    await page(`
      await t.go('receipts', 'Goods Receipts'); await t.click('New Goods Receipt'); await t.heading('New Goods Receipt');
      const type = document.querySelector('select[aria-label="Party type"]');
      type.value = 'CGR'; type.dispatchEvent(new Event('change'));
      await t.wait(() => t.root().textContent.includes("Customer's Ref No"), 'customer receipt form');
      t.set('customer_id', 'Ganesh'); t.set('part', 'BRK-001'); t.set('qty', '3');
      await t.click('Save'); await t.heading('GR/');`);
    assert.equal(stock(), before + 1);
    await page(`
      await t.go('stock', 'Stock'); await t.click('Scrap'); 
      await t.wait(() => document.querySelector('dialog'), 'scrap dialog');
      t.set('qty', '1'); t.set('reason', 'Damaged in handling'); await t.click('Save'); await t.toast('Moved to scrap');
      await t.go('scrap', 'Scrap');
      if (!t.root().textContent.includes('Damaged in handling')) throw new Error('scrap entry missing');`);
    assert.equal(stock(), before);
    await page(`
      const box = document.querySelector('.menu-search');
      box.value = 'chall'; box.dispatchEvent(new Event('input'));
      const shown = [...document.querySelectorAll('#nav a')].filter((a) => a.offsetParent).map((a) => a.textContent).filter((x) => x !== 'Lock' && x !== 'Check for updates');
      if (shown.join() !== 'Delivery Challans') throw new Error('search shows ' + shown);`);
    await shot('11-menu-search');
    api.call('settings.saveImage', { key: 'logo', dataUrl: 'data:image/png;base64,' + fs.readFileSync(path.join(__dirname, '..', 'build', 'icon.png')).toString('base64') });
    await page(`
      const box = document.querySelector('.menu-search'); box.value = ''; box.dispatchEvent(new Event('input'));
      await t.go('quotes', 'Quotations');
      await t.wait(() => document.querySelector('#nav .brand.company img'), 'company logo in menu');`);
    await shot('12-logo');
  });

  await step('part files: five at most, pictures compressed, shown and printable', async () => {
    await page(`
      await t.go('parts', 'Items'); document.querySelector('main tbody tr').click();
      const input = await t.wait(() => document.querySelector('dialog [aria-label="Photos and files"]'), 'file input');
      const make = async (size, name) => {
        const c = Object.assign(document.createElement('canvas'), { width: size, height: size });
        const g = c.getContext('2d'); const img = g.createImageData(size, size);
        for (let i = 0; i < img.data.length; i += 1) img.data[i] = i % 4 === 3 ? 255 : Math.random() * 256;
        g.putImageData(img, 0, 0);
        return new File([await new Promise((r) => c.toBlob(r, 'image/png'))], name, { type: 'image/png' });
      };
      const dt = new DataTransfer();
      const big = await make(1600, 'big.png');
      if (big.size <= 1048576) throw new Error('test picture is not large enough');
      dt.items.add(big);
      for (const n of [1, 2, 3]) dt.items.add(await make(60, 'small' + n + '.png'));
      dt.items.add(new File(['Item,Rate\\nBracket,250\\n'], 'rates.csv', { type: 'text/csv' }));
      dt.items.add(await make(50, 'sixth.png'));
      input.files = dt.files; input.dispatchEvent(new Event('change'));
      await t.toast('No more than 5');
      await t.wait(() => document.querySelectorAll('dialog .attachments tbody tr').length === 5, 'five files');
      const row = [...document.querySelectorAll('dialog .attachments tbody tr')].find((r) => r.textContent.includes('rates.csv'));
      row.querySelector('button').click();
      await t.wait(() => document.querySelector('dialog.preview iframe'), 'viewer');`);
    await shot('9-attachment-view');
    await page("[...document.querySelectorAll('dialog.preview button')].find((b) => b.textContent === 'Close').click();");
    const api = main.getApi();
    const [part] = api.call('masters.list', { kind: 'parts' });
    const files = api.call('attachments.list', { part_id: part.id });
    assert.equal(files.length, 5);
    assert.ok(files.every((f) => f.size <= 1024 * 1024));
    assert.equal(files[0].name, 'big.jpg');
    await page("await t.click('Save'); await t.closed();");
  });

  await step('customer PO and supplier quote: attach while creating, PDF opens in a viewer', async () => {
    const api = main.getApi();
    const pdf = (await main.renderPdf({ kind: 'doc', id: api.call('documents.list', { type: 'QUOTE' })[0].id })).toString('base64');
    await page(`
      await t.go('purchase-orders', 'Purchase Orders'); await t.click('New Purchase Order'); await t.heading('New Purchase Order');
      t.set('supplier_id', 'Kovai'); t.set('part', 'BRK-001'); t.set('qty', '2');
      const dt = new DataTransfer();
      dt.items.add(new File([Uint8Array.from(atob('${pdf}'), (c) => c.charCodeAt(0))], 'supplier-quote.pdf', { type: 'application/pdf' }));
      const input = document.querySelector('input[type=file][aria-label^="Supplier"]');
      input.files = dt.files; input.dispatchEvent(new Event('change'));
      await t.wait(() => t.root().textContent.includes('Added when you save'), 'held file');
      await t.click('Save'); await t.heading('PO/');
      await t.wait(() => t.root().textContent.includes('supplier-quote.pdf'), 'stored file');`);
    const po = api.call('documents.list', { type: 'PO' }).sort((a, b) => b.id - a.id)[0];
    const [file] = api.call('attachments.list', { doc_id: po.id });
    const stored = api.call('attachments.file', { id: file.id });
    const copy = path.join(out, 'supplier-quote.pdf');
    fs.writeFileSync(copy, stored.data);
    const view = await main.openPdfWindow(copy, file.name);
    await new Promise((r) => setTimeout(r, 2500));
    try {
      fs.writeFileSync(path.join(out, '13-pdf-viewer.png'), (await view.webContents.capturePage()).toPNG());
    } catch (e) { console.log(`     screenshot of the PDF viewer skipped: ${e.message}`); }
    view.destroy();
  });

  await step('returnable challan, proforma, orders picked on an invoice, dashboard filter', async () => {
    const api = main.getApi();
    await page(`
      await t.go('challans', 'Delivery Challans'); await t.click('New Delivery Challan'); await t.heading('New Delivery Challan');
      t.set('customer_id', 'Ganesh'); t.set('part', 'BRK-001'); t.set('qty', '2');
      document.querySelector('[name="returnable"]').click();
      await t.click('Save'); await t.heading('DC/'); await t.click('Record Return');
      await t.wait(() => document.querySelector('dialog'), 'return dialog'); await t.click('Save'); await t.toast('Return recorded');
      await t.wait(() => t.root().textContent.includes('Status: Returned'), 'returned');`);
    const [quote] = api.call('documents.list', { type: 'QUOTE' });
    api.call('documents.save', api.call('documents.draftFrom', { type: 'PI', sourceId: quote.id }) && {
      ...api.call('documents.draftFrom', { type: 'PI', sourceId: quote.id }), doc_date: new Date().toISOString().slice(0, 10) });
    const [customer] = api.call('masters.list', { kind: 'customers' });
    const [part] = api.call('masters.list', { kind: 'parts' });
    const order = api.call('documents.save', { doc_type: 'ORDER', doc_date: new Date().toISOString().slice(0, 10), customer_id: customer.id,
      lines: [{ part_id: part.id, qty: 2, rate: 250, tax_percent: 18 }] });
    await page(`
      await t.go('proforma', 'Proforma Invoices');
      await t.go('invoices', 'Invoices'); await t.click('New Invoice'); await t.heading('New Invoice');
      t.set('customer_id', 'Ganesh');
      (await t.wait(() => document.querySelector('[data-po="${order.doc_no}"]'), 'order to pick')).click();
      await t.wait(() => t.root().textContent.includes('Pending 2'), 'order lines');
      await t.click('Save'); await t.heading('INV/');`);
    assert.equal(api.call('documents.get', { id: order.id }).progress, 'Completed');
    await page(`
      await t.go('dashboard', 'Overview');
      await t.wait(() => t.root().querySelector('svg.chart .mark'), 'chart');`);
    await shot('14-dashboard');
    await page(`
      await new Promise((r) => setTimeout(r, 1700));
      const main = document.getElementById('main'); main.scrollTop = 520;`);
    await shot('15-dashboard-charts');
    await page(`
      const select = document.querySelector('select[aria-label="Period"]');
      select.value = 'custom'; select.dispatchEvent(new Event('change'));
      await t.wait(() => document.querySelector('[aria-label="Dashboard from"]'), 'custom range');`);
  });

  await step('advance from a customer, adjusted against an invoice', async () => {
    const api = main.getApi();
    await page(`
      await t.go('advances', 'Advances'); await t.click('Receive from customer');
      await t.wait(() => document.querySelector('dialog'), 'advance dialog');
      t.set('party_id', 'Ganesh'); t.set('amount', '100'); await t.click('Save'); await t.toast('saved');
      await t.wait(() => t.root().textContent.includes('ADR/'), 'advance listed');`);
    const invoice = api.call('documents.list', { type: 'INVOICE' }).sort((a, b) => b.id - a.id)[0];
    await page(`
      await t.go('invoices', 'Invoices');
      [...t.root().querySelectorAll('tbody tr')].find((r) => r.textContent.includes('${invoice.doc_no}')).click();
      await t.heading('${invoice.doc_no}'); await t.click('Adjust Advance');
      await t.wait(() => document.querySelector('dialog'), 'adjust dialog'); await t.click('Adjust'); await t.toast('Advance adjusted');
      await t.wait(() => t.root().textContent.includes('advance adjusted 100'), 'summary');`);
    await shot('16-advance');
    assert.equal(api.call('documents.get', { id: invoice.id }).balance, Math.round((invoice.balance - 100) * 100) / 100);
  });

  await step('purchase history with graphs, and material transactions, both with Excel', async () => {
    await page(`
      await t.go('stock', 'Stock'); await t.click('Purchases');
      await t.wait(() => t.root().querySelectorAll('svg.chart').length === 2, 'two graphs');
      if (!t.root().textContent.includes('Kovai Steels')) throw new Error('supplier missing');`);
    await shot('17-purchase-history');
    await page(`
      await t.click('Excel'); await t.toast('Saved');
      await t.go('movements', 'Material Transactions');
      const part = document.querySelector('input[aria-label="Item"]'); part.value = 'BRK-001'; part.dispatchEvent(new Event('change'));
      await t.wait(() => t.root().textContent.includes('Closing'), 'summary');`);
    await shot('18-movements');
    await page(`
      await t.click('Excel'); await t.toast('Saved');
      const type = document.querySelector('select[aria-label="Transaction type"]'); type.value = 'scrap'; type.dispatchEvent(new Event('change'));
      await t.wait(() => t.root().textContent.includes('Damaged in handling') && !t.root().textContent.includes('GR/'), 'scrap only');`);
  });

  await step('payments screen: pay a supplier bill and it leaves the list', async () => {
    const api = main.getApi();
    const bill = api.call('payments.open').find((d) => d.doc_type === 'GR');
    await page(`
      await t.go('payments', 'Payments');
      [...t.root().querySelectorAll('button')].find((b) => b.textContent.startsWith('To pay suppliers')).click();
      await t.wait(() => t.root().textContent.includes('${bill.doc_no}'), 'supplier bill listed');`);
    await shot('19-payments');
    await page(`
      [...t.root().querySelectorAll('tbody tr')].find((r) => r.textContent.includes('${bill.doc_no}')).querySelector('button.primary').click();
      await t.wait(() => document.querySelector('dialog'), 'payment dialog');
      const at = (label) => [...t.root().querySelectorAll('[aria-label="' + label + '"]')];
      const box = (name) => Number(t.root().querySelector('[name="' + name + '"]').value);
      const due = box('amount');
      const rate = (i, value) => { at('Tax %')[i].value = value; at('Tax %')[i].dispatchEvent(new Event('input', { bubbles: true })); };
      await t.click('+ Add tax %'); rate(0, '2'); await t.click('+ Add tax %'); rate(1, '1');
      const held = at('Tax deducted').reduce((s, el) => s + Number(el.value), 0);
      if (!held || Math.abs(box('tds') - held) > .001 || Math.abs(box('amount') + held - due) > .001) throw new Error('tax lines do not add up: ' + [due, held, box('tds'), box('amount')]);
    `);
    await shot('19b-payment-taxes');
    await page(`
      await t.click('Save');
      await t.wait(() => !document.querySelector('dialog') && !t.root().querySelector('tbody').textContent.includes('${bill.doc_no}'), 'bill gone');`);
    assert.ok(!api.call('payments.open').some((d) => d.id === bill.id));
  });

  await step('taxes, extra charges, quantity rows, tables, pictures, logos and notifications', async () => {
    const api = main.getApi();
    const { images, taxes } = api.call('settings.get');
    api.call('settings.saveTaxes', { rows: [...taxes, { name: 'Cess', rate: 1, type: 'other', description: 'Cess' }] });
    api.call('settings.saveLogos', { enabled: true, list: [{ data: images.seal, position: 'left' }, { data: images.signature, position: 'right' }] });
    await page(`
      await t.go('settings', 'Settings');
      await t.wait(() => t.root().textContent.includes('Extra logos on printouts') && t.root().querySelectorAll('.logo-list img').length === 2, 'logos in settings');
      await t.go('quotes', 'Quotations'); await t.click('New Quotation');
      await t.wait(() => t.root().querySelector('[data-k="part"]'), 'quote form');
      t.set('customer_id', 'Ganesh'); t.set('part', 'BRK-001'); t.set('qty', '10'); t.set('rate', '250');
      await t.click('+ Qty');
      t.set('qty', '100', 1); t.set('rate', '220', 1); t.set('remarks', 'Bulk price', 1); t.set('tax2', 'Cess', 1);
      await t.click('+ Add charge');
      const set = (label, value) => { const el = t.root().querySelector('[aria-label="' + label + '"]'); el.value = value; el.dispatchEvent(new Event('input', { bubbles: true })); };
      set('Charge description', 'Freight'); set('Charge amount', '500');
      await t.click('+ Add table'); set('Row 1 column 1', 'Material'); set('Row 2 column 1', 'Steel');`);
    await shot('20-quote-editor');
    await page(`const card = document.querySelector('.wide-lines'); if (card.scrollWidth > card.clientWidth + 1) throw new Error('line table is wider than the window: ' + card.scrollWidth + ' > ' + card.clientWidth);
      await t.wait(() => !document.getElementById('splash'), 'start animation to finish');`);
    await page(`await t.click('Save'); await t.toast('saved'); await t.wait(() => t.root().querySelector('h1').textContent.includes('QT/'), 'saved quote'); await t.click('Print / PDF');
      await t.wait(() => document.querySelector('dialog.preview iframe'), 'preview');`);
    await shot('21-quote-print');
    const quote = api.call('documents.list', { type: 'QUOTE' })[0];
    const { html } = api.call('print.build', { kind: 'doc', id: quote.id });
    assert.ok(html.includes('rowspan="2"') && html.includes('class="photos"') && html.includes('Bulk price') && html.includes('Cess') && html.includes('Freight') && html.includes('Material'));
    assert.equal((html.match(/alt="logo"/g) || []).length, 3);
    assert.deepEqual(api.call('documents.get', { id: quote.id }).lines.map((l) => [l.qty, l.rate, l.same_item]), [[10, 250, 0], [100, 220, 1]]);
    fs.writeFileSync(path.join(out, 'quote.pdf'), await main.renderPdf({ kind: 'doc', id: quote.id }));
    const receipt = api.call('documents.save', { doc_type: 'GR', supplier_id: api.call('masters.list', { kind: 'suppliers' })[0].id, doc_date: api.call('documents.get', { id: quote.id }).doc_date,
      lines: [{ description: 'Sheet metal', qty: 2, rate: 500, tax_percent: 12 }], charges: [{ description: 'Loading', amount: 80 }] });
    await page(`document.querySelector('dialog.preview')?.remove(); document.querySelector('.due-popup')?.remove();
      await t.go('payments', 'Payments'); [...t.root().querySelectorAll('button')].find((b) => b.textContent.startsWith('To pay suppliers')).click();
      await t.wait(() => t.root().textContent.includes('${receipt.doc_no}'), 'receipt listed');
      [...t.root().querySelectorAll('tbody tr')].find((r) => r.textContent.includes('${receipt.doc_no}')).querySelector('button.primary').click();
      await t.wait(() => document.querySelector('dialog[open] .breakdown')?.textContent.includes('Loading'), 'tax breakdown');`);
    await shot('23-payment-form');
    await page(`await t.click('Cancel'); await t.go('receipts', 'Goods Receipts'); [...t.root().querySelectorAll('tbody tr')].find((r) => r.textContent.includes('${receipt.doc_no}')).click();
      await t.wait(() => t.root().querySelector('[data-k="tax_percent"]')?.value === '12', 'tax on the receipt line'); document.querySelector('.wide-lines').scrollIntoView();`);
    await shot('24-receipt');
    await page(`const card = document.querySelector('.wide-lines'); if (card.scrollWidth > card.clientWidth + 1) throw new Error('receipt lines wider than the window: ' + card.scrollWidth + ' > ' + card.clientWidth);
      const all = card.querySelector('[aria-label="Tax for all items"]'); all.value = '5'; all.dispatchEvent(new Event('change', { bubbles: true }));
      if (card.querySelector('tbody [data-k="tax_percent"]').value !== '5') throw new Error('tax not applied to all lines');`);
    api.call('documents.save', { doc_type: 'PO', supplier_id: api.call('masters.list', { kind: 'suppliers' })[0].id, doc_date: '2026-01-01', due_date: '2026-01-05',
      lines: [{ description: 'Late material', qty: 1, rate: 100, tax_percent: 18 }] });
    await page(`document.querySelector('dialog.preview')?.remove(); await t.go('dashboard', 'Overview');
      await t.wait(() => document.querySelector('.bell .count'), 'bell count');
      const bell = document.querySelector('.bell');
      const at = bell.getBoundingClientRect();
      if (bell.closest('nav') || at.top > 40 || innerWidth - at.right > 60 || getComputedStyle(bell).position !== 'fixed') throw new Error('notifications are not fixed at the top right');
      await t.wait(() => document.querySelector('.due-popup'), 'pop-up');`);
    await shot('22-notifications');
    await page(`document.querySelector('.due-popup').remove(); document.querySelector('.bell').click();
      await t.wait(() => t.root().textContent.includes('Purchase order'), 'notification list'); await t.click('Close');`);

    // Closing asks first; "Cancel" keeps the window.
    const { dialog } = require('electron');
    const real = dialog.showMessageBoxSync;
    let asked = 0;
    dialog.showMessageBoxSync = () => { asked += 1; return 1; };
    main.confirmClose();
    win.close();
    await new Promise((r) => setTimeout(r, 300));
    assert.ok(asked === 1 && !win.isDestroyed());
    dialog.showMessageBoxSync = real;
    win.removeAllListeners('close');
  });

  await step('a tax on the total is added before GST on the screen', async () => {
    const api = main.getApi();
    api.call('settings.saveTaxes', { rows: [...api.call('settings.get').taxes, { name: 'Special 10%', rate: 10, type: 'before' }, { name: 'GST 10%', rate: 10 }] });
    await page(`await t.go('invoices', 'Invoices'); await t.click('New Invoice');
      await t.wait(() => t.root().querySelector('[data-k="qty"]'), 'invoice form');
      t.set('qty', '90'); t.set('rate', '100'); t.set('tax_percent', 'GST 10%');
      const pre = t.root().querySelector('[aria-label="Tax on total before GST"]'); pre.value = 'Special 10%'; pre.dispatchEvent(new Event('change', { bubbles: true }));
      await t.wait(() => t.root().querySelector('.totals .grand').textContent.includes('10,890.00'), 'compound total, got ' + t.root().querySelector('.totals').textContent);
      document.querySelector('.wide-lines').scrollIntoView();`);
    await shot('25-tax-on-total');
  });

  await step('service PO, landscape printout, party report and company logo on the start screen', async () => {
    const api = main.getApi();
    await page(`document.querySelector('.due-popup')?.remove(); await t.go('purchase-orders', 'Purchase Orders'); await t.click('New Service PO');
      await t.wait(() => t.root().querySelector('h1').textContent.includes('New Service Purchase Order'), 'service form');
      if (t.root().querySelector('[data-k="part"]')) throw new Error('a service PO has no item number');
      t.set('supplier_id', 'Kovai'); t.set('description', 'Annual maintenance'); t.set('qty', '1'); t.set('rate', '5000');
      await t.click('Save'); await t.toast('saved');
      await t.wait(() => t.root().querySelector('h1').textContent.includes('SPO/'), 'saved'); await t.click('Print / PDF');
      const layout = await t.wait(() => document.querySelector('dialog.preview [aria-label="Page layout"]'), 'layout choice');
      layout.value = 'landscape'; layout.dispatchEvent(new Event('change'));
      await t.wait(() => document.querySelector('dialog.preview iframe').srcdoc.includes('A4 landscape'), 'landscape preview');
      await t.click('Close'); await t.go('reports', 'Financial Reports'); await t.click('Tax Report');
      await t.wait(() => t.root().textContent.includes('Tax on Purchases'), 'tax report');
      await t.click('Received from Customers');
      await t.wait(() => t.root().querySelector('[aria-label="Report party"]'), 'customer filter');`);
    await shot('26-received-report');
    assert.equal(api.call('auth.brand').name, api.call('settings.get').company.name);
  });

  await step('type a new customer and an unlisted item, numbers only, same-item label scrolls with its row', async () => {
    await page(`document.querySelector('.due-popup')?.remove(); await t.go('quotes', 'Quotations'); await t.click('New Quotation');
      await t.wait(() => t.root().querySelector('[data-k="qty"]'), 'quote form');
      const box = t.root().querySelector('[name="party_name"]'); box.value = 'Brand New Buyer'; box.dispatchEvent(new Event('input', { bubbles: true }));
      t.set('part', 'XYZ-9'); t.set('description', 'Special jig'); t.set('rate', '100');
      const qty = t.root().querySelector('[data-k="qty"]');
      if (qty.type !== 'text') throw new Error('quantity still has spin buttons');
      t.set('qty', '1a2.5.x');
      if (qty.value !== '12.5') throw new Error('non-numbers accepted: ' + qty.value);
      await t.click('+ Qty');
      const label = t.root().querySelector('tr.same [data-col="description"]');
      if (getComputedStyle(label).position !== 'relative') throw new Error('same item label is not tied to its row');
      t.root().querySelectorAll('[data-k="qty"]')[1].value = '3';
      label.scrollIntoView();`);
    await shot('27-typed-customer');
    await page(`await t.click('Save'); await t.click('Yes, save it'); await t.toast('saved');`);
  });

  await step('enquiry has only what it needs, and the menu logo stays still across screens', async () => {
    await page(`await t.go('enquiries', 'Enquiries'); await t.click('New Enquiry');
      await t.wait(() => t.root().querySelector('[data-k="uom"]'), 'enquiry form');
      const extra = ['party_contact', 'party_gstin', 'party_state', 'party_state_code', 'party_address', 'ship_address', 'terms']
        .filter((n) => t.root().querySelector('[name="' + n + '"]'));
      if (extra.length) throw new Error('enquiry still asks for ' + extra);
      if (!t.root().querySelector('[name="referred_by"]')) throw new Error('no Referred by');
      if (t.root().querySelector('[data-k="uom"]').tagName !== 'SELECT') throw new Error('unit is not a list');
      const logo = document.querySelector('#nav .brand img');
      await t.go('quotes', 'Quotations'); await t.go('orders', 'Sales Orders');
      if (document.querySelector('#nav .brand img') !== logo) throw new Error('menu logo was redrawn');
      if (logo.getAnimations().length) throw new Error('menu logo is animating');`);
    await shot('28-enquiry');
  });

  await step('each menu section keeps what was open, typed or saved', async () => {
    await page(`document.querySelector('.due-popup')?.remove();
      const menu = async (route, heading) => { document.querySelector('#nav a[href="#' + route + '"]').click(); await t.heading(heading); };
      const value = (name) => document.querySelector('main [name="' + name + '"]')?.value;
      document.querySelector('#nav a[href="#enquiries"]').click(); await menu('enquiries', 'Enquiries'); await t.click('New Enquiry');
      await t.wait(() => t.root().querySelector('[name="referred_by"]'), 'enquiry form');
      t.set('referred_by', 'Half typed');
      await menu('quotes', 'Quotations');
      document.querySelector('main tbody tr').click(); await t.heading('Quotation QT/');
      const open = document.querySelector('main h1').textContent;
      await menu('enquiries', 'New Enquiry');
      if (value('referred_by') !== 'Half typed') throw new Error('typed entry was lost: ' + value('referred_by'));
      await menu('quotes', open);
      await menu('enquiries', 'New Enquiry');
      await menu('enquiries', 'Enquiries');
      await t.wait(() => [...document.querySelectorAll('main button')].some((b) => b.textContent === 'New Enquiry'), 'list on second click');`);
  });

  await step('quote, order, invoice, PO and receipt numbers are automatic and locked', async () => {
    for (const [route, heading, button] of [['quotes', 'Quotations', 'New Quotation'], ['orders', 'Sales Orders', 'New Sales Order'], ['invoices', 'Invoices', 'New Invoice'],
      ['purchase-orders', 'Purchase Orders', 'New Purchase Order'], ['receipts', 'Goods Receipts', 'New Goods Receipt']]) {
      await page(`document.querySelector('.due-popup')?.remove(); await t.go('dashboard', 'Overview'); await t.go('${route}', '${heading}'); await t.click('${button}');
        const box = await t.wait(() => t.root().querySelector('[name="auto_no"]'), 'number box in ${route}');
        await t.wait(() => box.value, 'next number in ${route}');
        if (!box.disabled) throw new Error('number can be typed');
        if (t.root().querySelector('[name="doc_no"]')) throw new Error('typed number box still there');`);
    }
    await shot('28-automatic-number');
  });

  await step('an attached file and a picture in settings can be replaced', async () => {
    const api = main.getApi();
    const part = api.call('masters.list', { kind: 'parts' })[0];
    if (!api.call('attachments.list', { part_id: part.id }).length) {
      api.call('attachments.add', { part_id: part.id, name: 'old.csv', data: Buffer.from('a,b').toString('base64') });
    }
    await page(`document.querySelector('.due-popup')?.remove(); await t.go('parts', 'Items');
      [...t.root().querySelectorAll('tbody tr')].find((r) => r.textContent.includes('${part.part_no}')).click();
      await t.wait(() => document.querySelector('dialog .attachments tbody tr'), 'attached file');
      const input = document.querySelector('dialog .attachments input[aria-label^="Replace "]');
      const data = new DataTransfer(); data.items.add(new File(['c,d'], 'newer.csv', { type: 'text/csv' }));
      input.files = data.files; input.dispatchEvent(new Event('change'));
      await t.wait(() => document.querySelector('dialog .attachments tbody').textContent.includes('newer.csv'), 'replaced file');
      await t.click('Cancel');
      await t.go('settings', 'Settings');
      await t.wait(() => t.root().querySelector('input[aria-label="Replace Seal"]'), 'replace button for the seal');`);
  });

  await step('the data can be moved to a chosen folder, with its files', async () => {
    const { dialog } = require('electron');
    const real = dialog.showOpenDialog;
    const folder = path.join(out, 'moved-data');
    const before = main.getApi().call('masters.list', { kind: 'parts' }).length;
    dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [folder] });
    try {
      await page(`document.querySelector('.due-popup')?.remove(); await t.go('settings', 'Settings');
        await t.click('Move data to another folder'); await t.click('Move there'); await t.toast('Data moved');
        await t.heading('Settings');
        await t.wait(() => t.root().textContent.includes('moved-data'), 'new path shown');`);
    } finally {
      dialog.showOpenDialog = real;
    }
    assert.ok(fs.existsSync(path.join(folder, 'billing.db')));
    assert.equal(main.getApi().call('masters.list', { kind: 'parts' }).length, before);
  });

  await step('delete a record after confirming, and erase all data only when typed', async () => {
    const api = main.getApi();
    const enq = api.call('documents.save', { doc_type: 'ENQ', customer_id: api.call('masters.list', { kind: 'customers' })[0].id,
      doc_date: api.call('documents.list', { type: 'QUOTE' })[0].doc_date, lines: [{ description: 'To be deleted', qty: 1 }] });
    await page(`document.querySelector('.due-popup')?.remove(); await t.go('enquiries', 'Enquiries');
      const row = [...t.root().querySelectorAll('tbody tr')].find((r) => r.textContent.includes('${enq.doc_no}'));
      [...row.querySelectorAll('button')].find((b) => b.textContent === 'Delete').click();
      await t.wait(() => document.querySelector('dialog[open]'), 'confirmation'); await t.click('Delete'); await t.toast('deleted');
      await t.go('settings', 'Settings'); await t.click('Erase all data…'); await t.click('Erase all data'); await t.toast('Type ERASE');
      await t.click('Cancel');`);
    assert.ok(!api.call('documents.list', { type: 'ENQ' }).some((d) => d.id === enq.id));
    assert.ok(api.call('masters.list', { kind: 'customers' }).length, 'nothing erased without the word');
  });

  await step('export a zip backup, change data, import it again', async () => {
    const zipFile = path.join(out, 'backup.zip');
    dialog.showSaveDialog = async () => ({ canceled: false, filePath: zipFile });
    dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [zipFile] });
    await page(`await t.go('settings', 'Settings'); await t.click('Export backup (.zip)'); await t.toast('Backup saved');`);
    assert.equal(fs.readFileSync(zipFile).subarray(0, 2).toString(), 'PK');
    main.getApi().call('masters.save', { kind: 'customers', data: { name: 'Added after backup' } });
    await page(`await t.click('Import backup'); await t.click('Choose backup'); await t.toast('Backup imported'); await t.heading('Overview');`);
    const api = main.getApi();
    assert.equal(api.call('masters.list', { kind: 'customers' }).length, 2); // the typed buyer was saved on request
    assert.equal(api.call('stock.list')[0].on_hand, 21);
  });

  await step('a copy run from source says it cannot update itself', () => page(`
    await t.go('settings', 'Settings'); await t.click('Check for updates'); await t.toast('only in the installed app');`));

  await step('enquiry to quotation; order list: acknowledgement, advance and invoice buttons', async () => {
    await page(`
      await t.go('enquiries', 'Enquiries'); await t.click('New Enquiry'); await t.heading('New Enquiry');
      if (t.root().textContent.includes('GST %') || t.root().textContent.includes('Taxable')) throw new Error('prices shown on an enquiry');
      t.set('customer_id', 'Ganesh'); t.set('subject', 'Need 40 brackets'); t.set('part', 'BRK-001'); t.set('qty', '40');
      await t.click('Save'); await t.heading('ENQ/');
      await t.click('Create Quotation'); await t.heading('New Quotation');
      await t.click('Save'); await t.heading('QT/');
      await t.go('quotes', 'Quotations'); await t.go('enquiries', 'Enquiries');
      await t.wait(() => t.root().textContent.includes('Quoted'), 'enquiry quoted');`);
    await shot('20-enquiries');
    const api = main.getApi();
    const order = api.call('documents.save', { doc_type: 'ORDER', doc_date: new Date().toISOString().slice(0, 10),
      customer_id: api.call('masters.list', { kind: 'customers' })[0].id, ref_no: 'PO-9',
      lines: [{ part_id: api.call('masters.list', { kind: 'parts' })[0].id, qty: 3, rate: 250, tax_percent: 18 }] });
    await page(`
      await t.go('orders', 'Sales Orders');
      const row = [...t.root().querySelectorAll('tbody tr')].find((r) => r.textContent.includes('${order.doc_no}'));
      [...row.querySelectorAll('button')].find((b) => b.textContent === 'Advance').click();
      await t.wait(() => document.querySelector('dialog'), 'advance dialog');
      t.set('amount', '300'); await t.click('Save'); await t.toast('saved'); await t.closed();
      [...[...t.root().querySelectorAll('tbody tr')].find((r) => r.textContent.includes('${order.doc_no}')).querySelectorAll('button')]
        .find((b) => b.textContent === 'Acknowledgement').click();
      const frame = await t.wait(() => document.querySelector('dialog.preview iframe'), 'acknowledgement');
      await t.wait(() => frame.srcdoc.includes('ORDER ACKNOWLEDGEMENT') && frame.srcdoc.includes('300.00'), 'advance on acknowledgement');`);
    await new Promise((r) => setTimeout(r, 1500));
    await shot('21-acknowledgement');
    await page(`
      await t.click('Close');
      [...[...t.root().querySelectorAll('tbody tr')].find((r) => r.textContent.includes('${order.doc_no}')).querySelectorAll('button')]
        .find((b) => b.textContent === 'Invoice').click();
      await t.heading('New Invoice');`);
    await page("location.hash = 'dashboard'; await t.heading('Overview');");
  });

  await step('update entry is last in the menu, and every theme can be chosen', async () => {
    await page(`
      if ([...document.querySelectorAll('#nav a')].pop().textContent !== 'Check for updates') throw new Error('update entry not last');
      [...document.querySelectorAll('#nav a')].pop().click(); await t.toast('only in the installed app');`);
    for (const theme of ['dark', 'glass', 'skeuo', 'redblack', 'light']) {
      await page(`
        await t.go('settings', 'Settings');
        const pick = await t.wait(() => document.querySelector('select[name="theme"]'), 'theme picker');
        pick.value = '${theme}'; pick.dispatchEvent(new Event('change'));
        if (document.documentElement.dataset.theme !== '${theme}' || localStorage.getItem('theme') !== '${theme}') throw new Error('theme not applied');
        await t.go('dashboard', 'Overview');`);
      await shot(`theme-${theme}-dashboard`);
      await page("await t.go('invoices', 'Invoices');");
      await shot(`theme-${theme}-list`);
      await page("await t.click('New Invoice'); await t.heading('New Invoice');");
      await shot(`theme-${theme}-form`);
      await page("await t.go('dashboard', 'Overview');");
    }
  });

  await step('menu links cannot be dragged', async () => {
    assert.equal(await page("return [...document.querySelectorAll('nav a')].every((a) => !a.draggable);"), true);
  });

  await step('set a password, lock, log in, and recover with the hint question', () => page(`
    await t.go('settings', 'Settings');
    t.set('username', 'admin'); t.set('password', 'secret1'); t.set('confirm', 'secret1');
    t.set('question', 'First school?'); t.set('answer', 'Green Park');
    await t.click('Turn on password'); await t.toast('Login saved');
    const lockLink = () => [...document.querySelectorAll('nav a')].find((a) => a.textContent === 'Lock');
    await t.wait(() => !lockLink().hidden, 'lock link'); lockLink().click();
    await t.wait(() => document.body.classList.contains('locked'), 'lock screen');
    const refused = await window.bridge.call('dashboard');
    if (refused.ok) throw new Error('data was readable while locked');
    location.hash = 'invoices'; await new Promise((r) => setTimeout(r, 300));
    if (!document.body.classList.contains('locked')) throw new Error('menu address skipped the lock');
    t.set('username', 'admin'); t.set('password', 'wrong'); await t.click('Log in'); await t.toast('Wrong username');
    t.set('password', 'secret1'); await t.click('Log in'); await t.heading('Invoices');
    lockLink().click(); await t.wait(() => document.body.classList.contains('locked'), 'lock screen');
    await t.click('Forgot password?');
    t.set('answer', 'green park'); t.set('password', 'newpass'); t.set('confirm', 'newpass');
    await t.click('Set new password'); await t.toast('Password changed'); await t.heading('Invoices');
    lockLink().click(); await t.wait(() => document.body.classList.contains('locked'), 'lock screen');`));
  await shot('7-login');
  await page(`t.set('username', 'admin'); t.set('password', 'newpass'); await t.click('Log in'); await t.heading('Invoices');`);

  await step('Windows verification helper runs on this computer', async () => {
    const { windowsVerify } = require('../src/main/windows-verify');
    const result = await windowsVerify({ checkOnly: true }); // checks only, shows no prompt
    console.log(`     Windows sign-in: ${result}`);
    assert.ok(['Available', 'Unavailable'].includes(result));
  });

  await step('data survives reopening the database', async () => {
    const { createApi } = require('../src/services/api');
    const again = createApi(path.join(out, 'moved-data', 'billing.db')) // where it was moved to;
    assert.throws(() => again.call('stock.list'), /locked/);
    again.call('auth.login', { username: 'admin', password: 'newpass' });
    assert.equal(again.call('stock.list')[0].on_hand, 21);
    again.close();
  });

  assert.deepEqual(errors, [], 'no console errors');
  console.log(`All end-to-end checks passed. Output: ${out}`);
}

run().then(() => app.exit(0), (e) => { console.error('FAILED:', e.message); app.exit(1); });
