'use strict';

VIEWS.settings = async () => {
  const [s, series, dataPath, lock, version] = await Promise.all([api('settings.get'), api('numbering.list'), api('native.dataPath'),
    api('auth.status'), api('native.version')]);
  const UPDATE_MESSAGES = {
    current: () => 'You have the latest version.',
    downloading: (v) => `Downloading version ${v}. You will be asked to install it when it is ready.`,
    ready: (v) => `Version ${v} is ready to install.`,
    offline: () => 'Could not check for updates. Check the internet connection and try again.',
    unsupported: () => 'Updates work only in the installed app.',
  };

  const companyFields = [
    ['name', 'Company Name *', 'wide'], ['gstin', 'GSTIN'], ['pan', 'PAN'], ['address', 'Address', 'full', 'textarea'],
    ['city', 'City'], ['state', 'State'], ['state_code', 'State Code (GST, e.g. 33)'], ['pincode', 'PIN Code'],
    ['phone', 'Phone'], ['email', 'Email'], ['website', 'Website'], ['signatory_name', 'Signatory Name'],
  ];
  const bankFields = [
    ['bank_holder', 'Account Holder Name', 'wide'], ['bank_name', 'Bank Name'], ['bank_branch', 'Branch'],
    ['bank_account', 'Account No'], ['bank_ifsc', 'IFSC Code'],
  ];
  const grid = (fields) => h('div', { class: 'grid' },
    fields.map(([name, label, cls, type]) => field({ name, label, cls, type }, s.company[name])));
  const company = grid(companyFields);
  const bank = grid(bankFields);
  // Both cards are saved together: saving the company replaces all of its fields.
  const saveCompany = () => api('settings.saveCompany', { ...values(company), ...values(bank) });

  const imageCard = (key, label) => {
    const holder = h('div');
    const draw = (dataUrl) => holder.replaceChildren(
      dataUrl ? h('img', { class: 'thumb', src: dataUrl, alt: label }) : h('p', { class: 'muted' }, 'Not uploaded'),
      dataUrl ? h('div', null, h('button', { class: 'small danger', onclick: async () => {
        await api('settings.saveImage', { key, dataUrl: null });
        if (key === 'logo') refreshBrand();
        draw(null);
      } }, 'Remove')) : '');
    draw(s.images[key]);
    return h('div', null, h('label', null, `${label} (PNG or JPG, under 2 MB)`, h('input', {
      type: 'file', accept: 'image/png,image/jpeg', name: `file_${key}`,
      onchange: (e) => {
        const file = e.target.files[0];
        if (!file) return;
        const reader = new FileReader();
        reader.onload = async () => {
          await api('settings.saveImage', { key, dataUrl: reader.result });
          if (key === 'logo') refreshBrand();
          draw(reader.result);
          toast(`${label} saved`);
        };
        reader.readAsDataURL(file);
      },
    })), holder);
  };

  const options = h('div', { class: 'grid' },
    field({ name: 'print_seal', label: 'Print seal on documents', type: 'checkbox' }, s.options.print_seal),
    field({ name: 'print_signature', label: 'Print signature on documents', type: 'checkbox' }, s.options.print_signature),
    field({ name: 'round_off', label: 'Round totals to the nearest rupee', type: 'checkbox' }, s.options.round_off));

  const numbering = h('tbody', null, series.map((r) => h('tr', { 'data-type': r.doc_type },
    h('td', null, r.label),
    h('td', null, h('input', { name: 'format', value: r.format, 'aria-label': `${r.label} format` })),
    h('td', null, h('input', { name: 'padding', type: 'number', value: r.padding, 'aria-label': 'Digits' })),
    h('td', null, h('input', { name: 'next_no', type: 'number', value: r.next_no, 'aria-label': 'Next number' })),
    h('td', null, h('input', { name: 'yearly', type: 'checkbox', checked: !!r.yearly, 'aria-label': 'Restart every year' })))));

  const TERM_LABELS = { QUOTE: 'Quotation', ORDER: 'Sales Order', INVOICE: 'Invoice', PO: 'Purchase Order', GR: 'Goods Receipt', CN: 'Credit Note', DN: 'Debit Note (Customer)', SDN: 'Debit Note (Supplier)', DC: 'Delivery Challan', PI: 'Proforma Invoice' };
  const terms = h('div', { class: 'grid' }, Object.entries(TERM_LABELS)
    .map(([name, label]) => field({ name, label, type: 'textarea', cls: 'wide' }, s.terms[name])));

  const save = (label, fn) => h('div', { class: 'actions' }, h('button', { class: 'primary', onclick: async () => { await fn(); toast(`${label} saved`); } }, `Save ${label}`));

  show(h('div', { class: 'bar' }, h('h1', null, 'Settings')),
    h('div', { class: 'card' }, h('h3', null, 'Company details, address and contact'), company,
      save('company details', saveCompany)),
    h('div', { class: 'card' }, h('h3', null, 'Bank account details'),
      h('p', { class: 'muted' }, 'Printed on quotations, invoices and proforma invoices once an account number is entered.'),
      bank, save('bank details', saveCompany)),
    h('div', { class: 'card' }, h('h3', null, 'Logo, seal and signature'),
      h('div', { class: 'grid' }, imageCard('logo', 'Company logo (BillWay logo prints until you upload one)'), imageCard('seal', 'Seal'), imageCard('signature', 'Signature')),
      options, save('print options', () => api('settings.saveOptions', values(options)))),
    h('div', { class: 'card' }, h('h3', null, 'Document numbers'),
      h('p', { class: 'muted' }, 'Use {SEQ} for the running number, {FY} for financial year (26-27), {YYYY} and {MM}. GST invoice numbers may be at most 16 characters.'),
      h('table', { class: 'lines' }, h('thead', null, h('tr', null, ['Document', 'Format', 'Digits', 'Next number', 'Restart yearly'].map((t) => h('th', null, t)))), numbering),
      save('numbering', () => api('numbering.save', { rows: [...numbering.children].map((tr) => ({ doc_type: tr.dataset.type, ...values(tr) })) }))),
    h('div', { class: 'card' }, h('h3', null, 'Terms & conditions (filled in on new documents)'), terms,
      save('terms', () => api('settings.saveTerms', values(terms)))),
    loginCard(lock),
    h('div', { class: 'card' }, h('h3', null, 'Updates'), h('p', { class: 'muted' }, `Installed version: ${version}`),
      h('button', { onclick: async () => {
        const found = await api('native.checkUpdate');
        toast(UPDATE_MESSAGES[found.status](found.version));
      } }, 'Check for updates')),
    h('div', { class: 'card' }, h('h3', null, 'Data'), h('p', { class: 'muted' }, `Database file: ${dataPath}`),
      h('p', { class: 'muted' }, 'A backup is a zip file with everything: documents, settings, seal, signature and part images.'),
      h('button', { onclick: async () => { const file = await api('native.backup'); if (file) toast(`Backup saved to ${file}`); } }, 'Export backup (.zip)'), ' ',
      h('button', { onclick: async () => {
        if (!(await confirmAction('Importing a backup replaces everything now in BillWay. A copy of the current data is kept as billing-before-restore.db.', 'Choose backup'))) return;
        await restoreBackup();
      } }, 'Import backup')));
};
