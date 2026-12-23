'use strict';

VIEWS.settings = async () => {
  const [s, series, dataPath, lock, version] = await Promise.all([api('settings.get'), api('numbering.list'), api('native.dataPath'),
    api('auth.status'), api('native.version')]);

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
    const store = (file) => {
      if (!file) return;
      const reader = new FileReader();
      reader.onload = async () => {
        await api('settings.saveImage', { key, dataUrl: reader.result });
        if (key === 'logo') refreshBrand();
        draw(reader.result);
        toast(`${label} saved`);
      };
      reader.readAsDataURL(file);
    };
    const add = h('input', { type: 'file', accept: 'image/png,image/jpeg', name: `file_${key}`,
      onchange: (e) => { store(e.target.files[0]); e.target.value = ''; } });
    const adding = h('label', null, `${label} (PNG or JPG, under 2 MB)`, add);
    const draw = (dataUrl) => {
      adding.hidden = !!dataUrl; // with a picture there, Replace and Remove take its place
      holder.replaceChildren(
        dataUrl ? h('img', { class: 'thumb', src: dataUrl, alt: label }) : h('p', { class: 'muted' }, 'Not uploaded'),
        dataUrl ? h('div', null, h('b', null, label), ' ', replaceButton(`Replace ${label}`, 'image/png,image/jpeg', store), ' ',
          h('button', { class: 'small danger', onclick: async () => {
            await api('settings.saveImage', { key, dataUrl: null });
            if (key === 'logo') refreshBrand();
            draw(null);
          } }, 'Remove')) : '');
    };
    draw(s.images[key]);
    return h('div', null, adding, holder);
  };

  const options = h('div', { class: 'grid' },
    field({ name: 'print_seal', label: 'Print seal on documents', type: 'checkbox' }, s.options.print_seal),
    field({ name: 'print_signature', label: 'Print signature on documents', type: 'checkbox' }, s.options.print_signature),
    field({ name: 'round_off', label: 'Round totals to the nearest rupee', type: 'checkbox' }, s.options.round_off),
    field({ name: 'quote_photos', label: 'Print item photos on quotations', type: 'checkbox' }, s.options.quote_photos),
    field({ name: 'photo_mm', label: 'Printed photo width in mm (10 to 80)', type: 'number' }, s.options.photo_mm));
  const alerts = h('div', { class: 'grid' },
    field({ name: 'notify', label: 'Show pop-up when something is due', type: 'checkbox' }, s.options.notify),
    field({ name: 'notify_days', label: 'Days before the due date', type: 'number' }, s.options.notify_days));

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
    taxCard(s.taxes), logoCard(s.logos),
    h('div', { class: 'card' }, h('h3', null, 'Due date notifications'),
      h('p', { class: 'muted' }, 'Sales orders, purchase orders, money to receive and money to pay. Shown while BillWay is open.'),
      alerts, save('notification settings', async () => { await api('settings.saveOptions', values(alerts)); refreshBell(); })),
    h('div', { class: 'card' }, h('h3', null, 'Document numbers'),
      h('p', { class: 'muted' }, 'Use {SEQ} for the running number, {FY} for financial year (26-27), {YYYY} and {MM}. GST invoice numbers may be at most 16 characters.'),
      h('table', { class: 'lines' }, h('thead', null, h('tr', null, ['Document', 'Format', 'Digits', 'Next number', 'Restart yearly'].map((t) => h('th', null, t)))), numbering),
      save('numbering', () => api('numbering.save', { rows: [...numbering.children].map((tr) => ({ doc_type: tr.dataset.type, ...values(tr) })) }))),
    h('div', { class: 'card' }, h('h3', null, 'Terms & conditions (filled in on new documents)'), terms,
      save('terms', () => api('settings.saveTerms', values(terms)))),
    loginCard(lock),
    h('div', { class: 'card' }, h('h3', null, 'Appearance'), h('div', { class: 'grid' }, themePicker()),
      h('p', { class: 'muted' }, 'Changes at once, on this computer. Printouts and PDFs stay black on white.')),
    h('div', { class: 'card' }, h('h3', null, 'Updates'), h('p', { class: 'muted' }, `Installed version: ${version}`),
      h('button', { onclick: checkForUpdates }, 'Check for updates')),
    h('div', { class: 'card' }, h('h3', null, 'Data'), h('p', { class: 'muted' }, `Database file: ${dataPath}`),
      h('p', { class: 'muted' }, 'Photos, attached files and logos are inside this file. Choose a folder on this computer, not a network or cloud-synced one.'),
      h('p', null, h('button', { onclick: async () => { if (await changeDataFolder()) navigate(); } }, 'Move data to another folder')),
      h('p', { class: 'muted' }, 'A backup is a zip file with everything: documents, accounts, stock, attached files and pictures, logos, seal, signature, settings and theme.'),
      h('button', { onclick: async () => { const file = await api('native.backup', { theme: document.documentElement.dataset.theme }); if (file) toast(`Backup saved to ${file}`); } }, 'Export backup (.zip)'), ' ',
      h('button', { onclick: async () => {
        if (!(await confirmAction('Importing a backup replaces everything now in BillWay. A copy of the current data is kept as billing-before-restore.db.', 'Choose backup'))) return;
        await restoreBackup();
      } }, 'Import backup')),
    eraseCard());
};

function themePicker() {
  const picker = field({ name: 'theme', label: 'Theme', type: 'select', options: THEMES }, document.documentElement.dataset.theme);
  picker.querySelector('select').addEventListener('change', (e) => {
    applyTheme(e.target.value);
    api('settings.saveTheme', { theme: e.target.value });
  });
  return picker;
}

// The taxes offered on documents.
function taxCard(taxes) {
  const tbody = h('tbody');
  const add = (t = {}) => {
    const tr = h('tr', null,
      h('td', null, h('input', { name: 'name', value: t.name || '', 'aria-label': 'Tax name', placeholder: 'GST 18%, Cess, TCS…' })),
      h('td', { style: 'width:100px' }, h('input', { name: 'rate', type: 'number', step: 'any', value: t.rate ?? '', 'aria-label': 'Tax rate' })),
      h('td', { style: 'width:190px' }, h('select', { name: 'type', 'aria-label': 'Tax kind' },
        h('option', { value: 'gst' }, 'GST (CGST + SGST / IGST)'), h('option', { value: 'other' }, 'Separate tax'), h('option', { value: 'before' }, 'On total, before GST'))),
      h('td', null, h('input', { name: 'description', value: t.description || '', 'aria-label': 'Tax description' })),
      h('td', { style: 'width:36px' }, h('button', { type: 'button', class: 'small', title: 'Remove tax', onclick: () => tr.remove() }, '×')));
    tr.querySelector('select').value = t.type || 'gst';
    tbody.append(tr);
  };
  taxes.forEach(add);
  return h('div', { class: 'card' }, h('h3', null, 'Taxes'),
    h('p', { class: 'muted' }, 'Only these can be chosen on documents. A separate tax is added on a line beside its GST. A tax on total is added to the whole amount first, and GST is then charged on the new amount. Documents already saved keep their tax.'),
    h('table', { class: 'lines' }, h('thead', null, h('tr', null, ['Name', 'Rate %', 'Kind', 'Description', ''].map((t) => h('th', null, t)))), tbody),
    h('div', { class: 'actions' }, h('button', { type: 'button', onclick: () => add() }, '+ Add tax'),
      h('button', { class: 'primary', onclick: async () => {
        await api('settings.saveTaxes', { rows: [...tbody.children].map((tr) => values(tr)) });
        toast('Taxes saved');
      } }, 'Save taxes')));
}

// More logos on printouts. Changes are saved as they are made.
function logoCard(logos) {
  const state = { enabled: logos.enabled, list: logos.list.map((l) => ({ ...l })) };
  const save = async () => { await api('settings.saveLogos', state); toast('Logos saved'); draw(); };
  const holder = h('div');
  const draw = () => {
    const add = h('input', { type: 'file', accept: 'image/png,image/jpeg', 'aria-label': 'Add logo', onchange: (e) => {
      const file = e.target.files[0];
      if (!file) return;
      const reader = new FileReader();
      reader.onload = () => {
        state.list.push({ data: reader.result, position: 'right' });
        save().catch(() => { state.list.pop(); draw(); });
      };
      reader.readAsDataURL(file);
    } });
    holder.replaceChildren(!state.enabled ? '' : h('div', null,
      h('div', { class: 'logo-list' }, state.list.map((logo, i) => {
        const side = h('select', { 'aria-label': 'Logo position', onchange: () => { logo.position = side.value; save(); } },
          h('option', { value: 'left' }, 'Top left'), h('option', { value: 'right' }, 'Top right'));
        side.value = logo.position;
        return h('div', null, h('img', { class: 'thumb', src: logo.data, alt: `Logo ${i + 2}` }), side,
          replaceButton(`Replace logo ${i + 2}`, 'image/png,image/jpeg', (file) => {
            const reader = new FileReader();
            reader.onload = () => {
              const before = logo.data;
              logo.data = reader.result;
              save().catch(() => { logo.data = before; draw(); });
            };
            reader.readAsDataURL(file);
          }),
          h('button', { type: 'button', class: 'small danger', onclick: () => { state.list.splice(i, 1); save(); } }, 'Remove'));
      })),
      state.list.length < 4 ? h('label', null, 'Add a logo (PNG or JPG, under 2 MB)', add) : h('p', { class: 'muted' }, 'At most 4 extra logos.')));
  };
  draw();
  const toggle = h('input', { type: 'checkbox', checked: state.enabled, onchange: () => { state.enabled = toggle.checked; save(); } });
  return h('div', { class: 'card' }, h('h3', null, 'Extra logos on printouts'),
    h('p', { class: 'muted' }, 'The company logo above always prints at the top left. Turn this on to add more at the top left or right.'),
    h('label', { class: 'check' }, toggle, 'Print extra logos'), holder);
}

// Format: empty the software, after typing a word so that it cannot happen by a stray click.
function eraseCard() {
  const ask = () => {
    const body = h('div', { class: 'grid' },
      h('p', { class: 'full warn' }, 'This erases every customer, supplier, item, document, payment, stock and account entry. A copy is kept as billing-before-erase.db next to the database.'),
      field({ name: 'everything', label: 'Also erase company details, logos, settings and the password', type: 'checkbox', cls: 'full', default: false }),
      field({ name: 'confirm', label: 'Type ERASE to confirm', cls: 'wide' }));
    modal('Erase all data', body, async (v) => {
      await api('native.erase', v);
      location.hash = '';
      location.reload();
    }, 'Erase all data');
  };
  return h('div', { class: 'card' }, h('h3', null, 'Format data'),
    h('p', { class: 'muted' }, 'Start again with an empty software. Take a backup first if you may want the records later.'),
    h('button', { type: 'button', class: 'danger', onclick: ask }, 'Erase all data…'));
}
