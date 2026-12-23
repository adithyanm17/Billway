'use strict';

const MASTER_UI = {
  customers: {
    title: 'Customers', one: 'Customer',
    columns: [['Name', 'name'], ['Phone', 'phone'], ['GSTIN', 'gstin'], ['State', 'state'], ['Person In Charge', 'person_incharge']],
    fields: [
      { name: 'name', label: 'Customer Name *', cls: 'wide' }, { name: 'segment', label: 'Segment' },
      { name: 'person_incharge', label: 'Person In Charge' }, { name: 'email', label: 'Mail ID' },
      { name: 'phone', label: 'Phone Number' }, { name: 'alt_phone', label: 'Alternate Phone' },
      { name: 'classification', label: 'Classification', type: 'select', options: [['Domestic', 'Domestic'], ['International', 'International']] },
      { name: 'region', label: 'Region' }, { name: 'gstin', label: 'GSTIN' }, { name: 'pan', label: 'PAN' },
      { name: 'state', label: 'State' }, { name: 'state_code', label: 'State Code (GST, e.g. 33)' },
      { name: 'address', label: 'Billing Address', type: 'textarea', cls: 'full' },
      { name: 'shipping_address', label: 'Shipping Address (if different)', type: 'textarea', cls: 'full' },
      { name: 'active', label: 'Active', type: 'checkbox' },
    ],
  },
  suppliers: {
    title: 'Suppliers', one: 'Supplier',
    columns: [['Name', 'name'], ['Phone', 'phone'], ['GSTIN', 'gstin'], ['Contact', 'contact_person'], ['Supplies', 'item_supplying']],
    fields: [
      { name: 'name', label: 'Supplier Name *', cls: 'wide' }, { name: 'contact_person', label: 'Contact Person' },
      { name: 'phone', label: 'Phone' }, { name: 'email', label: 'Email' },
      { name: 'gstin', label: 'GSTIN' }, { name: 'pan', label: 'PAN' },
      { name: 'state', label: 'State' }, { name: 'state_code', label: 'State Code (GST, e.g. 33)' },
      { name: 'payment_terms_days', label: 'Payment terms (days)', type: 'number' },
      { name: 'lead_time_days', label: 'Lead time (days)', type: 'number' },
      { name: 'item_supplying', label: 'Item Supplying' },
      { name: 'address', label: 'Address', type: 'textarea', cls: 'full' },
      { name: 'bank_details', label: 'Bank Details', type: 'textarea', cls: 'wide' },
      { name: 'notes', label: 'Notes', type: 'textarea', cls: 'wide' },
      { name: 'active', label: 'Active', type: 'checkbox' },
    ],
  },
  parts: {
    title: 'Items', one: 'Item',
    columns: [['Item No', 'part_no'], ['Name', 'name'], ['Unit', 'uom'], ['HSN', 'hsn'],
      ['Sale Rate', (r) => inr(r.sale_rate), 'n'], ['Purchase Rate', (r) => inr(r.purchase_rate), 'n']],
    fields: [
      { name: 'part_no', label: 'Item No *' }, { name: 'name', label: 'Item Name *', cls: 'wide' },
      { name: 'category', label: 'Category' }, { name: 'part_type', label: 'Type' },
      { name: 'uom', label: 'Unit *' }, { name: 'hsn', label: 'HSN Code' },
      { name: 'sale_rate', label: 'Sale Rate', type: 'number' }, { name: 'purchase_rate', label: 'Purchase Rate', type: 'number' },
      { name: 'safety_stock', label: 'Low stock alert at', type: 'number' },
      { name: 'drawing_no', label: 'Drawing No' }, { name: 'revision', label: 'Drawing Revision' },
      { name: 'description', label: 'Description', type: 'textarea', cls: 'full' },
      { name: 'track_stock', label: 'Keep stock (untick for services)', type: 'checkbox' },
      { name: 'active', label: 'Active', type: 'checkbox' },
    ],
  },
};

async function editMaster(kind, row, onSaved) {
  const ui = MASTER_UI[kind];
  const data = row || (kind === 'parts' ? { uom: 'Nos' } : {});
  const files = kind === 'parts' ? await attachmentPanel({ title: 'Photos and files', owner: row ? { part_id: row.id } : null }) : null;
  const unit = (f) => (f.name !== 'uom' ? f : { ...f, type: 'select', options: ['', ...new Set([...UOMS, data.uom].filter(Boolean))].map((u) => [u, u || '—']) });
  const body = h('div', { class: 'grid' }, ui.fields.map((f) => field(unit(f), data[f.name])), files?.element,
    row ? h('div', { class: 'full' }, h('button', {
      type: 'button', class: 'danger small',
      onclick: async (e) => {
        if (!(await confirmAction(`Delete ${ui.one.toLowerCase()} "${row.name}" permanently?`, 'Delete'))) return;
        await api('masters.delete', { kind, id: row.id });
        e.target.closest('dialog').remove();
        onSaved();
      },
    }, 'Delete')) : null);
  modal(row ? `Edit ${ui.one}` : `New ${ui.one}`, body, async (v) => {
    const id = await api('masters.save', { kind, data: { ...v, id: row?.id } });
    await files?.flush({ part_id: id });
    toast(`${ui.one} saved`);
    onSaved(id);
  });
}

Object.keys(MASTER_UI).forEach((kind) => {
  VIEWS[kind] = async () => {
    const ui = MASTER_UI[kind];
    const rows = await api('masters.list', { kind });
    const holder = h('div');
    const draw = (q) => holder.replaceChildren(table(
      [...ui.columns, ['', (r) => (r.active ? '' : badge('Inactive'))]],
      rows.filter((r) => matches(r, q)), (r) => editMaster(kind, r, VIEWS[kind]),
    ));
    draw('');
    let query = '';
    const exportFields = ui.fields.map((f) => [f.label.replace(' *', ''), f.type === 'checkbox' ? (r) => (r[f.name] ? 'Yes' : 'No') : f.name]);
    show(h('div', { class: 'bar' }, h('h1', null, ui.title), searchBox((q) => { query = q; draw(q); }),
      excelButton(ui.title, () => sheet(ui.title, exportFields, rows.filter((r) => matches(r, query)))),
      h('button', { class: 'primary', onclick: () => editMaster(kind, null, VIEWS[kind]) }, `New ${ui.one}`)), holder);
  };
});
