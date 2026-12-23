'use strict';
// Sales orders, purchase orders and unpaid bills that are due soon or already late.
const { today } = require('./util');
const { balanceOf, progress } = require('./documents');

const WHAT = { ORDER: 'Sales order', PO: 'Purchase order', INVOICE: 'Payment to receive', GR: 'Payment to make' };

module.exports = (db) => ({
  'notifications.list': () => {
    const { options } = require('./settings')(db)['settings.get']();
    const now = today();
    const limit = new Date(Date.parse(now) + options.notify_days * 86400000).toISOString().slice(0, 10);
    const rows = db.prepare("SELECT * FROM documents WHERE doc_type IN ('ORDER','PO','INVOICE','GR') AND status='active' AND closed=0").all();
    const items = [];
    rows.forEach((d) => {
      const money = d.doc_type === 'INVOICE' || d.doc_type === 'GR';
      const due = d.due_date || (money ? d.doc_date : '');
      if (!due || due > limit) return;
      const balance = money ? balanceOf(db, d).balance : null;
      if (money ? balance <= 0 : progress(db, d) !== 'Pending') return;
      const days = Math.round((Date.parse(due) - Date.parse(now)) / 86400000);
      items.push({
        key: `${d.id}:${due}`, id: d.id, doc_type: d.doc_type, doc_no: d.doc_no, party: d.party_name, what: WHAT[d.doc_type],
        due, days, amount: money ? balance : d.total,
      });
    });
    items.sort((a, b) => a.days - b.days || a.doc_no.localeCompare(b.doc_no));
    return { enabled: options.notify, items };
  },
});
