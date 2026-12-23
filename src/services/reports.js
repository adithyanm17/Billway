'use strict';
// Financial reports. Every report returns { title, period, columns, rows, note } so that the
// screen, the printout and the Excel file are all produced from the same figures.
const { balanceOf, progress, usedQty, invoiced, returnedQty } = require('./documents');
const { fail, money, qty, today, date } = require('./util');

// key, title, what the dates mean: 'range', 'asOn' or 'none' (current position)
const REPORTS = [
  ['profit-loss', 'Profit and Loss', 'range'],
  ['balance-sheet', 'Balance Sheet', 'asOn'],
  ['trial-balance', 'Trial Balance', 'asOn'],
  ['cash-bank', 'Cash and Bank Book', 'range'],
  ['day-book', 'Day Book', 'range'],
  ['sales-register', 'Sales Register', 'range', 'customer'],
  ['purchase-register', 'Purchase Register', 'range', 'supplier'],
  ['received-customers', 'Received from Customers', 'range', 'customer'],
  ['paid-suppliers', 'Paid to Suppliers', 'range', 'supplier'],
  ['tax-report', 'Tax Report', 'range'],
  ['tax-detail', 'Tax Details by Document', 'range'],
  ['tds-report', 'TDS Report', 'range'],
  ['gst-summary', 'GST Summary', 'range'],
  ['hsn-summary', 'HSN Summary of Sales', 'range'],
  ['sales-by-customer', 'Sales by Customer', 'range'],
  ['sales-by-item', 'Sales by Item', 'range'],
  ['receivables', 'Receivables Ageing', 'none'],
  ['payables', 'Payables Ageing', 'none'],
  ['payment-register', 'Receipts and Payments', 'range'],
  ['stock-summary', 'Stock Summary', 'range'],
  ['order-status', 'Sales Order Status', 'status'],
  ['po-status', 'Purchase Order Status', 'status'],
  ['excess-material', 'Excess Material', 'range'],
  ['scrap-register', 'Scrap Register', 'range'],
  ['job-work', 'Returnable Challans', 'status'],
  ['advances', 'Advance Register', 'none'],
];

const col = (label, num = false) => ({ label, num });
const count = (label) => ({ label, num: true, qty: true }); // a quantity, not money
const bold = (...cells) => ({ cells, bold: true });
const sum = (rows, i) => money(rows.reduce((s, r) => s + (Number(r[i]) || 0), 0));
const day = (iso) => iso.split('-').reverse().join('-');
const before = (iso) => new Date(Date.parse(iso) - 86400000).toISOString().slice(0, 10);

module.exports = (db) => {
  const all = (sql, ...args) => db.prepare(sql).all(...args);

  // Ledger balances (debit positive) including opening balances, up to and including a date.
  const balances = (from, to) => all(`SELECT l.id, l.name, l.opening_balance, l.opening_type, g.name AS grp, g.nature,
      COALESCE((SELECT SUM(e.dr-e.cr) FROM voucher_entries e JOIN vouchers v ON v.id=e.voucher_id
        WHERE e.ledger_id=l.id AND v.voucher_date BETWEEN ? AND ?),0) AS moved
    FROM ledgers l JOIN ledger_groups g ON g.id=l.group_id ORDER BY g.name, l.name`, from, to)
    .map((l) => {
      const opening = l.opening_type === 'Dr' ? l.opening_balance : -l.opening_balance;
      return { ...l, opening, moved: money(l.moved), balance: money(opening + l.moved) };
    });

  // Stock on a date: quantity and value at average purchase cost.
  const stockOn = (upTo) => all(`SELECT p.id, p.part_no, p.name, p.uom, p.purchase_rate,
      COALESCE((SELECT SUM(qty) FROM stock_moves WHERE part_id=p.id AND move_date<=?
        AND (doc_id IS NULL OR doc_id NOT IN (SELECT id FROM documents WHERE returnable=1))),0) AS q,
      (SELECT SUM(qty*unit_cost)/NULLIF(SUM(qty),0) FROM stock_moves WHERE part_id=p.id AND move_date<=?
        AND unit_cost>0 AND reason IN ('GR','ADJUST','REVERSE GR')) AS cost
    FROM parts p WHERE p.track_stock=1 ORDER BY p.part_no`, upTo, upTo)
    .map((p) => {
      const rate = money(p.cost > 0 ? p.cost : p.purchase_rate);
      return { ...p, q: qty(p.q), rate, value: money(qty(p.q) * rate) };
    });
  const stockValue = (upTo) => money(stockOn(upTo).reduce((s, p) => s + p.value, 0));
  // Stock brought in by opening entries and corrections (not bought through a receipt).
  const stockEntered = (from, to) => money(db.prepare(`SELECT COALESCE(SUM(qty*unit_cost),0) AS v FROM stock_moves
    WHERE ((reason='ADJUST' AND qty>0) OR reason IN ('CUSTGR','REVERSE CUSTGR')) AND move_date BETWEEN ? AND ?`).get(from, to).v);

  function profit(from, to) {
    const rows = balances(from, to)
      .filter((l) => l.nature === 'Income' || l.nature === 'Expense')
      .map((l) => ({ ...l, amount: l.moved }));
    const group = (names) => rows.filter((l) => names.includes(l.grp) && l.amount !== 0);
    const trading = { income: group(['Sales Accounts']), expense: group(['Purchase Accounts', 'Direct Expenses']) };
    const other = {
      income: rows.filter((l) => l.nature === 'Income' && l.grp !== 'Sales Accounts' && l.amount !== 0),
      expense: rows.filter((l) => l.nature === 'Expense' && !['Purchase Accounts', 'Direct Expenses'].includes(l.grp) && l.amount !== 0),
    };
    const total = (list, sign) => money(list.reduce((s, l) => s + sign * l.amount, 0));
    const sales = total(trading.income, -1);
    const costs = total(trading.expense, 1);
    const opening = from > '0001-01-01' ? stockValue(before(from)) : 0;
    const entered = stockEntered(from, to);
    const closing = stockValue(to);
    const gross = money(sales - (opening + entered + costs - closing));
    const net = money(gross + total(other.income, -1) - total(other.expense, 1));
    return { trading, other, sales, costs, opening, entered, closing, gross, net };
  }

  // Invoices and notes (or receipts and supplier notes) with their tax split; returns are negative.
  function register(types, from, to, party) {
    return all(`SELECT * FROM documents WHERE doc_type IN (${types.map(() => '?').join(',')}) AND status='active'
      AND doc_date BETWEEN ? AND ? ORDER BY doc_date, id`, ...types, from, to)
      .filter((d) => !party || d.customer_id === party || d.supplier_id === party).map((d) => {
      const sign = d.doc_type === 'CN' || d.doc_type === 'SDN' ? -1 : 1;
      // Charges that carry GST count as taxable value; the others are shown apart.
      const charges = JSON.parse(d.charges || '[]');
      const untaxed = money(charges.filter((c) => !c.tax_percent).reduce((s, c) => s + c.amount, 0));
      const igst = d.inter_state ? d.tax_total : 0;
      const cgst = d.inter_state ? 0 : money(d.tax_total / 2);
      const sgst = d.inter_state ? 0 : money(d.tax_total - cgst);
      return { ...d, sign, taxable: sign * money(d.subtotal + d.charges_total - untaxed), cgst: sign * cgst, sgst: sign * sgst, igst: sign * igst,
        before: sign * d.pre_tax_total, other: sign * d.other_tax_total, untaxed: sign * untaxed,
        round: sign * d.round_off, value: sign * d.total };
    });
  }

  // Money taken from customers (IN) or paid to suppliers (OUT): bills, advances, and refunds as negatives.
  function money_(direction, from, to, party) {
    const side = direction === 'IN' ? 'customer_id' : 'supplier_id';
    const sign = (d) => (d === direction ? 1 : -1);
    // A bill on an unsaved name has no record id, so bills are told apart by their type.
    const mine = (r) => (r.doc_type ? (r.doc_type === 'INVOICE') === (direction === 'IN') : !!r[side]) && (!party || r[side] === party);
    const bills = all(`SELECT p.*, d.doc_no, d.doc_type, d.party_name, d.customer_id, d.supplier_id FROM payments p JOIN documents d ON d.id=p.doc_id
      WHERE p.status='active' AND p.pay_date BETWEEN ? AND ?`, from, to).filter(mine)
      .map((p) => [p.pay_date, p.pay_no, p.party_name, p.doc_no, p.mode, p.txn_ref || '', p.remarks || '', sign(p.direction) * p.amount,
        sign(p.direction) * p.tds, sign(p.direction) * p.other_deduction]);
    const advances = all("SELECT * FROM advances WHERE status='active' AND adv_date BETWEEN ? AND ?", from, to).filter(mine)
      .map((a) => [a.adv_date, a.adv_no, a.party_name, 'Advance', a.mode, a.txn_ref || '', a.remarks || '', a.amount, a.tds, 0]);
    const refunds = all(`SELECT u.*, a.adv_no, a.party_name, a.customer_id, a.supplier_id FROM advance_uses u JOIN advances a ON a.id=u.advance_id
      WHERE u.status='active' AND u.kind='refund' AND u.use_date BETWEEN ? AND ?`, from, to).filter(mine)
      .map((u) => [u.use_date, `${u.adv_no}-R${u.id}`, u.party_name, 'Advance refund', u.mode, u.txn_ref || '', '', -u.amount, 0, 0]);
    const rows = [...bills, ...advances, ...refunds].sort((a, b) => a[0].localeCompare(b[0])).map((r) => [day(r[0]), ...r.slice(1)]);
    return { columns: [col('Date'), col('Number'), col(direction === 'IN' ? 'Customer' : 'Supplier'), col('Against'), col('Mode'),
      col('Transaction ID'), col('Note'), col(direction === 'IN' ? 'Received' : 'Paid', true), col('TDS', true), col('Other Deductions', true)],
    rows: [...rows, bold('Total', '', '', '', '', '', '', sum(rows, 7), sum(rows, 8), sum(rows, 9))] };
  }

  // Every tax amount on sales and purchase documents, one entry per document, tax and rate.
  function taxLines(from, to) {
    const out = [];
    register(['INVOICE', 'CN', 'DN', 'GR', 'SDN'], from, to).forEach((d) => {
      const side = ['GR', 'SDN'].includes(d.doc_type) ? 'in' : 'out';
      const found = new Map();
      const put = (tax, rate, value, amount) => {
        if (!amount && !rate) return;
        const key = `${tax}|${rate}`;
        const t = found.get(key) || { doc: d, side, tax, rate, value: 0, amount: 0 };
        t.value = money(t.value + d.sign * value);
        t.amount = money(t.amount + d.sign * amount);
        found.set(key, t);
      };
      const raised = 1 + (d.pre_tax_percent || 0) / 100;
      all('SELECT * FROM doc_lines WHERE doc_id=?', d.id).forEach((l) => {
        put('GST', l.tax_percent, money(l.taxable * raised), l.tax_amount);
        if (l.tax2_name) put(l.tax2_name, l.tax2_percent, money(l.taxable * raised), l.tax2_amount);
      });
      JSON.parse(d.charges || '[]').forEach((c) => put('GST', c.tax_percent, money(c.amount * raised), c.tax_amount));
      if (d.pre_tax_name) put(d.pre_tax_name, d.pre_tax_percent, money(d.subtotal + d.charges_total), d.pre_tax_total);
      out.push(...found.values());
    });
    return out;
  }

  const TYPE_NAME = { INVOICE: 'Invoice', CN: 'Credit Note', DN: 'Debit Note', GR: 'Goods Receipt', SDN: 'Debit Note' };
  function registerReport(types, party, from, to, only) {
    const rows = register(types, from, to, only).map((d) => [day(d.doc_date), TYPE_NAME[d.doc_type], d.doc_no, d.party_name,
      d.party_gstin || '', d.taxable, d.before, d.cgst, d.sgst, d.igst, d.other, d.untaxed, d.round, d.value]);
    return {
      columns: [col('Date'), col('Type'), col('Number'), col(party), col('GSTIN'), col('Taxable', true), col('Tax Before GST', true), col('CGST', true),
        col('SGST', true), col('IGST', true), col('Other Tax', true), col('Untaxed Charges', true), col('Round Off', true), col('Total', true)],
      rows: [...rows, bold('Total', '', '', '', '', ...[5, 6, 7, 8, 9, 10, 11, 12, 13].map((i) => sum(rows, i)))],
    };
  }

  const salesLines = (from, to) => all(`SELECT l.*, d.doc_type, d.party_name, d.customer_id, d.affects_stock
    FROM doc_lines l JOIN documents d ON d.id=l.doc_id
    WHERE d.doc_type IN ('INVOICE','CN','DN') AND d.status='active' AND d.doc_date BETWEEN ? AND ?`, from, to)
    .map((l) => ({ ...l, sign: l.doc_type === 'CN' ? -1 : 1 }));

  function grouped(lines, keyOf, start, add) {
    const map = new Map();
    lines.forEach((l) => {
      const key = keyOf(l);
      if (!map.has(key)) map.set(key, start(l));
      add(map.get(key), l);
    });
    return [...map.values()];
  }

  function ageing(type) {
    const now = today();
    const byParty = new Map();
    all("SELECT * FROM documents WHERE doc_type=? AND status='active' ORDER BY doc_date", type).forEach((d) => {
      const { balance } = balanceOf(db, d);
      if (balance === 0) return;
      const age = Math.floor((Date.parse(now) - Date.parse(d.due_date || d.doc_date)) / 86400000);
      const bucket = age <= 0 ? 0 : age <= 30 ? 1 : age <= 60 ? 2 : age <= 90 ? 3 : 4;
      const row = byParty.get(d.party_name) || [d.party_name, 0, 0, 0, 0, 0, 0];
      row[bucket + 1] = money(row[bucket + 1] + balance);
      row[6] = money(row[6] + balance);
      byParty.set(d.party_name, row);
    });
    const rows = [...byParty.values()].sort((a, b) => b[6] - a[6]);
    return {
      columns: [col(type === 'INVOICE' ? 'Customer' : 'Supplier'), col('Not yet due', true), col('1-30 days', true),
        col('31-60 days', true), col('61-90 days', true), col('Over 90 days', true), col('Total', true)],
      rows: [...rows, bold('Total', ...[1, 2, 3, 4, 5, 6].map((i) => sum(rows, i)))],
      note: 'Outstanding today. Age is counted from the due date, or the document date if there is none.',
    };
  }

  function orderStatus(type, done, wanted) {
    const next = type === 'ORDER' ? 'INVOICE' : 'GR';
    const rows = [];
    all("SELECT * FROM documents WHERE doc_type=? AND status<>'revised' ORDER BY doc_date, id", type).forEach((d) => {
      const status = progress(db, d);
      if (wanted && status !== wanted) return;
      all('SELECT * FROM doc_lines WHERE doc_id=? ORDER BY line_no', d.id).forEach((l) => {
        const used = type === 'ORDER' ? invoiced(db, l.id) : usedQty(db, l.id, next);
        const pending = status === 'Pending' ? Math.max(0, qty(l.qty - used)) : 0;
        rows.push([status, d.doc_no, day(d.doc_date), d.party_name, l.part_no || '', l.description, l.qty, used, pending,
          l.rate, money(pending * l.rate)]);
      });
    });
    return {
      columns: [col('Status'), col('Number'), col('Date'), col(type === 'ORDER' ? 'Customer' : 'Supplier'), col('Item No'),
        col('Description'), count('Ordered'), count(done), count('Pending'), col('Rate', true), col('Pending Value', true)],
      rows: [...rows, bold('Total', '', '', '', '', '', '', '', '', '', sum(rows, 10))],
      note: 'Pending value is before tax and discount.',
    };
  }

  // What came in beyond the purchase orders: more than ordered, or an item that was on no PO of that receipt.
  function excessMaterial(from, to) {
    const received = new Map();
    const rows = [];
    all(`SELECT l.*, d.id AS gr, d.doc_no, d.doc_date, d.party_name, s.qty AS ordered, po.doc_no AS po_no,
        EXISTS (SELECT 1 FROM doc_lines x WHERE x.doc_id=d.id AND x.source_line_id IS NOT NULL) AS has_po
      FROM doc_lines l JOIN documents d ON d.id=l.doc_id LEFT JOIN doc_lines s ON s.id=l.source_line_id
      LEFT JOIN documents po ON po.id=s.doc_id
      WHERE d.doc_type='GR' AND d.status='active' AND d.doc_date<=? ORDER BY d.doc_date, d.id, l.line_no`, to).forEach((l) => {
      let over = 0;
      if (l.source_line_id) {
        const before_ = received.get(l.source_line_id) || 0;
        const after = qty(before_ + l.qty);
        received.set(l.source_line_id, after);
        over = qty(Math.max(0, after - l.ordered) - Math.max(0, before_ - l.ordered));
      } else if (l.has_po) over = l.qty;
      if (over > 0 && l.doc_date >= from) {
        rows.push([day(l.doc_date), l.doc_no, l.party_name, l.po_no || '', l.part_no || '', l.description,
          l.source_line_id ? l.ordered : '', l.qty, over, l.rate, money(over * l.rate),
          l.source_line_id ? 'More than ordered' : 'Not on the PO']);
      }
    });
    return {
      columns: [col('Date'), col('GR No'), col('Supplier'), col('PO No'), col('Item No'), col('Description'), count('Ordered'),
        count('Received'), count('Excess Qty'), col('Rate', true), col('Excess Value', true), col('Reason')],
      rows: [...rows, bold('Total', '', '', '', '', '', '', '', '', '', sum(rows, 10), '')],
      note: 'Receipts entered without any purchase order are normal entries and are not listed.',
    };
  }

  const build = {
    'order-status': (from, to, status) => orderStatus('ORDER', 'Invoiced', status),
    'po-status': (from, to, status) => orderStatus('PO', 'Received', status),
    'excess-material': excessMaterial,
    'job-work': (from, to, wanted) => {
      const rows = [];
      all("SELECT * FROM documents WHERE returnable=1 AND status<>'revised' ORDER BY doc_date, id").forEach((d) => {
        const state = d.status !== 'active' ? 'Cancelled' : progress(db, d) === 'Returned' ? 'Completed' : 'Pending';
        if (wanted && state !== wanted) return;
        all('SELECT * FROM doc_lines WHERE doc_id=? ORDER BY line_no', d.id).forEach((l) => {
          const back = returnedQty(db, l.id);
          rows.push([state, d.doc_no, day(d.doc_date), d.party_name, day(d.due_date), l.part_no || '', l.description, l.qty, back,
            state === 'Pending' ? qty(l.qty - back) : 0]);
        });
      });
      return { columns: [col('Status'), col('Challan No'), col('Date'), col('Sent To'), col('Expected Back'), col('Item No'), col('Description'),
        count('Sent'), count('Returned'), count('Pending')], rows };
    },
    'scrap-register': (from, to) => {
      const rows = all(`SELECT s.*, p.part_no, p.name, p.uom FROM scrap s JOIN parts p ON p.id=s.part_id
        WHERE s.status='active' AND s.scrap_date BETWEEN ? AND ? ORDER BY s.scrap_date, s.id`, from, to)
        .map((s) => [day(s.scrap_date), s.part_no, s.name, s.qty, s.uom, s.unit_cost, money(s.qty * s.unit_cost), s.reason]);
      return { columns: [col('Date'), col('Item No'), col('Name'), count('Qty'), col('UoM'), col('Cost', true), col('Value', true), col('Reason')],
        rows: [...rows, bold('Total', '', '', '', '', '', sum(rows, 6), '')] };
    },
    'profit-loss': (from, to) => {
      const p = profit(from, to);
      const line = (name, amount) => [`    ${name}`, amount];
      const rows = [
        bold('Sales', ''), ...p.trading.income.map((l) => line(l.name, -l.amount)), bold('Net Sales', p.sales),
        bold('Cost of Goods Sold', ''), line('Opening stock', p.opening),
        ...(p.entered ? [line('Stock added without purchase (opening, correction, customer material)', p.entered)] : []),
        ...p.trading.expense.map((l) => line(l.name, l.amount)), line('Less: Closing stock', -p.closing),
        bold('Cost of Goods Sold', money(p.opening + p.entered + p.costs - p.closing)),
        bold(p.gross >= 0 ? 'Gross Profit' : 'Gross Loss', p.gross),
        bold('Other Income', ''), ...p.other.income.map((l) => line(l.name, -l.amount)),
        bold('Indirect Expenses', ''), ...p.other.expense.map((l) => line(l.name, l.amount)),
        bold(p.net >= 0 ? 'Net Profit' : 'Net Loss', p.net),
      ];
      return { columns: [col('Particulars'), col('Amount', true)], rows, note: 'Stock is valued at average purchase cost.' };
    },

    'balance-sheet': (from, to) => {
      const ledgers = balances('0000-00-00', to);
      const side = (nature, sign) => ledgers.filter((l) => l.nature === nature && l.balance !== 0)
        .map((l) => [l.grp, l.name, money(sign * l.balance)]);
      const difference = money(ledgers.reduce((s, l) => s + l.opening, 0));
      const entered = stockEntered('0000-00-00', to);
      const net = profit('0001-01-01', to).net;
      // A customer in credit, or a supplier in debit, is an advance: show it on the other side of the sheet.
      const flipped = (grp, sign, label) => ledgers.filter((l) => l.grp === grp && sign * l.balance < 0)
        .map((l) => [label, l.name, money(-sign * l.balance)]);
      const fromCustomers = flipped('Sundry Debtors', 1, 'Advances from Customers');
      const toSuppliers = flipped('Sundry Creditors', -1, 'Advances to Suppliers');
      const usual = (rows) => rows.filter((r) => !(['Sundry Debtors', 'Sundry Creditors'].includes(r[0]) && r[2] < 0));
      const liabilities = [...usual(side('Liability', -1)), ...fromCustomers, ['Capital Account', 'Profit and Loss to date', net],
        ...(entered ? [['Capital Account', 'Opening stock, corrections and customer material', entered]] : []),
        ...(difference ? [['Capital Account', 'Difference in opening balances', difference]] : [])];
      const closing = stockValue(to);
      const assets = [...usual(side('Asset', 1)), ...toSuppliers, ...(closing ? [['Stock-in-Hand', 'Closing stock', closing]] : [])];
      return {
        columns: [col('Group'), col('Ledger'), col('Amount', true)],
        rows: [bold('LIABILITIES', '', ''), ...liabilities, bold('Total Liabilities', '', sum(liabilities, 2)),
          bold('ASSETS', '', ''), ...assets, bold('Total Assets', '', sum(assets, 2))],
      };
    },

    'trial-balance': (from, to) => {
      const rows = balances('0000-00-00', to).filter((l) => l.balance !== 0)
        .map((l) => [l.name, l.grp, l.balance > 0 ? l.balance : '', l.balance < 0 ? -l.balance : '']);
      return { columns: [col('Ledger'), col('Group'), col('Debit', true), col('Credit', true)],
        rows: [...rows, bold('Total', '', sum(rows, 2), sum(rows, 3))] };
    },

    'cash-bank': (from, to) => {
      const rows = [];
      balances('0000-00-00', before(from)).filter((l) => ['Cash-in-Hand', 'Bank Accounts'].includes(l.grp)).forEach((l) => {
        const entries = all(`SELECT v.voucher_date, v.voucher_no, v.narration, e.dr, e.cr FROM voucher_entries e
          JOIN vouchers v ON v.id=e.voucher_id WHERE e.ledger_id=? AND v.voucher_date BETWEEN ? AND ?
          ORDER BY v.voucher_date, v.id`, l.id, from, to);
        if (!entries.length && !l.balance) return;
        let running = l.balance;
        rows.push(bold(l.name, '', 'Opening balance', '', '', running));
        entries.forEach((e) => {
          running = money(running + e.dr - e.cr);
          rows.push([day(e.voucher_date), e.voucher_no, e.narration || '', e.dr || '', e.cr || '', running]);
        });
        rows.push(bold('', '', 'Closing balance', money(entries.reduce((s, e) => s + e.dr, 0)),
          money(entries.reduce((s, e) => s + e.cr, 0)), running));
      });
      return { columns: [col('Date'), col('Voucher'), col('Narration'), col('Received', true), col('Paid', true), col('Balance', true)],
        rows, note: 'A negative balance means the account is overdrawn or its opening balance has not been entered.' };
    },

    'day-book': (from, to) => {
      const rows = all(`SELECT v.voucher_date, v.voucher_no, v.voucher_type, l.name, e.dr, e.cr FROM voucher_entries e
        JOIN vouchers v ON v.id=e.voucher_id JOIN ledgers l ON l.id=e.ledger_id
        WHERE v.voucher_date BETWEEN ? AND ? ORDER BY v.voucher_date, v.id, e.id`, from, to)
        .map((r) => [day(r.voucher_date), r.voucher_no, r.voucher_type, r.name, r.dr || '', r.cr || '']);
      return { columns: [col('Date'), col('Voucher'), col('Type'), col('Ledger'), col('Debit', true), col('Credit', true)],
        rows: [...rows, bold('Total', '', '', '', sum(rows, 4), sum(rows, 5))] };
    },

    'sales-register': (from, to, status, party) => registerReport(['INVOICE', 'CN', 'DN'], 'Customer', from, to, party),
    'purchase-register': (from, to, status, party) => registerReport(['GR', 'SDN'], 'Supplier', from, to, party),
    'received-customers': (from, to, status, party) => money_('IN', from, to, party),
    'paid-suppliers': (from, to, status, party) => money_('OUT', from, to, party),

    // Tax by tax and rate: what was charged on sales against what was paid on purchases.
    'tax-report': (from, to) => {
      const groups = new Map();
      taxLines(from, to).forEach((t) => {
        const key = `${t.tax}|${t.rate}`;
        const g = groups.get(key) || { tax: t.tax, rate: t.rate, sv: 0, st: 0, pv: 0, pt: 0 };
        if (t.side === 'out') { g.sv = money(g.sv + t.value); g.st = money(g.st + t.amount); } else { g.pv = money(g.pv + t.value); g.pt = money(g.pt + t.amount); }
        groups.set(key, g);
      });
      const rows = [...groups.values()].sort((a, b) => a.tax.localeCompare(b.tax) || a.rate - b.rate)
        .map((g) => [g.tax, g.rate, g.sv, g.st, g.pv, g.pt, money(g.st - g.pt)]);
      return { columns: [col('Tax'), count('Rate %'), col('Sales Value', true), col('Tax on Sales', true), col('Purchase Value', true),
        col('Tax on Purchases', true), col('Net Payable', true)],
      rows: [...rows, bold('Total', '', '', sum(rows, 3), '', sum(rows, 5), sum(rows, 6))], note: 'Returns are deducted. A negative net is tax to your credit.' };
    },

    'tax-detail': (from, to) => {
      const rows = taxLines(from, to).map((t) => [day(t.doc.doc_date), TYPE_NAME[t.doc.doc_type], t.doc.doc_no, t.doc.party_name,
        t.side === 'out' ? 'Sales' : 'Purchase', t.tax, t.rate, t.value, t.amount]);
      return { columns: [col('Date'), col('Type'), col('Number'), col('Party'), col('On'), col('Tax'), count('Rate %'), col('Value', true), col('Tax Amount', true)],
        rows: [...rows, bold('Total', '', '', '', '', '', '', '', sum(rows, 8))] };
    },

    'tds-report': (from, to) => {
      const list = (direction) => money_(direction, from, to).rows.filter((r) => !r.cells && r[8])
        .map((r) => [r[0], r[1], r[2], direction === 'IN' ? 'Deducted by customer' : 'Deducted from supplier', r[8]]);
      const rows = [...list('IN'), ...list('OUT')];
      return { columns: [col('Date'), col('Number'), col('Party'), col('TDS'), col('Amount', true)], rows: [...rows, bold('Total', '', '', '', sum(rows, 4))] };
    },

    'gst-summary': (from, to) => {
      const line = (name, list) => [name, ...['taxable', 'cgst', 'sgst', 'igst'].map((k) => money(list.reduce((s, d) => s + d[k], 0)))];
      const out = line('Outward supplies (sales, net of notes)', register(['INVOICE', 'CN', 'DN'], from, to));
      const input = line('Inward supplies (purchases, net of notes)', register(['GR', 'SDN'], from, to));
      const net = [1, 2, 3, 4].map((i) => money(out[i] - input[i]));
      const withTotal = (r) => [...r, money(r[2] + r[3] + r[4])];
      return {
        columns: [col('Particulars'), col('Taxable', true), col('CGST', true), col('SGST', true), col('IGST', true), col('Total Tax', true)],
        rows: [withTotal(out), withTotal(input), { cells: withTotal(['Net (output less input)', ...net]), bold: true }],
        note: 'A summary for checking. It does not apply the GST set-off order between IGST, CGST and SGST.',
      };
    },

    'hsn-summary': (from, to) => {
      const rows = grouped(salesLines(from, to), (l) => `${l.hsn}|${l.tax_percent}|${l.uom}`,
        (l) => [l.hsn || '-', l.uom || '', l.tax_percent, 0, 0, 0],
        (r, l) => {
          if (l.doc_type === 'INVOICE' || l.affects_stock) r[3] = qty(r[3] + l.sign * l.qty);
          r[4] = money(r[4] + l.sign * l.taxable);
          r[5] = money(r[5] + l.sign * l.tax_amount);
        });
      return { columns: [col('HSN/SAC'), col('UoM'), count('GST %'), count('Qty'), col('Taxable', true), col('Tax', true)],
        rows: [...rows, bold('Total', '', '', '', sum(rows, 4), sum(rows, 5))] };
    },

    'sales-by-customer': (from, to) => {
      const rows = grouped(register(['INVOICE', 'CN', 'DN'], from, to), (d) => d.customer_id ?? d.party_name,
        (d) => [d.party_name, 0, 0, 0],
        (r, d) => { r[1] += d.doc_type === 'INVOICE' ? 1 : 0; r[2] = money(r[2] + d.taxable); r[3] = money(r[3] + d.value); })
        .sort((a, b) => b[3] - a[3]);
      return { columns: [col('Customer'), count('Invoices'), col('Taxable', true), col('Total', true)],
        rows: [...rows, bold('Total', sum(rows, 1), sum(rows, 2), sum(rows, 3))] };
    },

    'sales-by-item': (from, to) => {
      const rows = grouped(salesLines(from, to), (l) => l.part_id || l.description,
        (l) => [l.part_no || '-', l.description, 0, 0],
        (r, l) => {
          if (l.doc_type === 'INVOICE' || l.affects_stock) r[2] = qty(r[2] + l.sign * l.qty);
          r[3] = money(r[3] + l.sign * l.taxable);
        }).sort((a, b) => b[3] - a[3]);
      return { columns: [col('Item No'), col('Description'), count('Qty'), col('Taxable Value', true)],
        rows: [...rows, bold('Total', '', '', sum(rows, 3))] };
    },

    advances: () => {
      const list = require('./advances')(db)['advances.list']().filter((a) => a.status === 'active').reverse();
      const rows = list.map((a) => [day(a.adv_date), a.adv_no, a.direction === 'IN' ? 'Customer' : 'Supplier', a.party_name,
        a.order_no || '', a.gross, a.adjusted, a.refunded, a.unused]);
      return {
        columns: [col('Date'), col('Number'), col('Type'), col('Party'), col('Order / PO'), col('Advance', true), col('Adjusted', true),
          col('Refunded', true), col('Unused', true)],
        rows: [...rows, bold('Total', '', '', '', '', sum(rows, 5), sum(rows, 6), sum(rows, 7), sum(rows, 8))],
        note: 'Receivables and payables ageing do not net off unused advances.',
      };
    },
    receivables: () => ageing('INVOICE'),
    payables: () => ageing('GR'),

    'payment-register': (from, to) => {
      const bills = all(`SELECT p.*, d.doc_no, d.party_name FROM payments p JOIN documents d ON d.id=p.doc_id
        WHERE p.status='active' AND p.pay_date BETWEEN ? AND ?`, from, to)
        .map((p) => [p.pay_date, p.pay_no, p.party_name, p.doc_no, p.mode, p.txn_ref, p.direction, p.amount, p.tds, p.other_deduction]);
      const advances = all("SELECT * FROM advances WHERE status='active' AND adv_date BETWEEN ? AND ?", from, to)
        .map((a) => [a.adv_date, a.adv_no, a.party_name, 'Advance', a.mode, a.txn_ref, a.direction, a.amount, a.tds, 0]);
      const refunds = all(`SELECT u.*, a.adv_no, a.party_name, a.direction FROM advance_uses u JOIN advances a ON a.id=u.advance_id
        WHERE u.status='active' AND u.kind='refund' AND u.use_date BETWEEN ? AND ?`, from, to)
        .map((u) => [u.use_date, `${u.adv_no}-R${u.id}`, u.party_name, 'Advance refund', u.mode, u.txn_ref, u.direction === 'IN' ? 'OUT' : 'IN', u.amount, 0, 0]);
      const rows = [...bills, ...advances, ...refunds].sort((x, y) => x[0].localeCompare(y[0]))
        .map(([date_, no, party, against, mode, ref, direction, amount, tds, other]) => [day(date_), no, party, against, mode, ref || '',
          direction === 'IN' ? amount : '', direction === 'OUT' ? amount : '', tds || '', other || '']);
      return { columns: [col('Date'), col('Number'), col('Party'), col('Against'), col('Mode'), col('Transaction ID'),
        col('Received', true), col('Paid', true), col('TDS', true), col('Other Deductions', true)],
      rows: [...rows, bold('Total', '', '', '', '', '', sum(rows, 6), sum(rows, 7), sum(rows, 8), sum(rows, 9))] };
    },

    'stock-summary': (from, to) => {
      const opening = new Map(stockOn(before(from)).map((p) => [p.id, p.q]));
      const moved = new Map(all(`SELECT part_id, SUM(CASE WHEN qty>0 THEN qty ELSE 0 END) AS i,
        SUM(CASE WHEN qty<0 THEN -qty ELSE 0 END) AS o FROM stock_moves WHERE move_date BETWEEN ? AND ? GROUP BY part_id`, from, to)
        .map((m) => [m.part_id, m]));
      const rows = stockOn(to).map((p) => [p.part_no, p.name, p.uom, opening.get(p.id) || 0, qty(moved.get(p.id)?.i || 0),
        qty(moved.get(p.id)?.o || 0), p.q, p.rate, p.value]);
      return { columns: [col('Item No'), col('Name'), col('UoM'), count('Opening'), count('In'), count('Out'),
        count('Closing'), col('Avg Cost', true), col('Value', true)],
      rows: [...rows, bold('Total', '', '', '', '', '', '', '', sum(rows, 8))],
      note: 'In and Out include reversals from edited or cancelled documents.' };
    },
  };

  return {
    'reports.list': () => REPORTS.map(([key, title, dates, party]) => ({ key, title, dates, party })),

    'reports.run': ({ key, from, to, status, party_id }) => {
      const [, title, dates, party] = REPORTS.find((r) => r[0] === key) || fail('Unknown report');
      const wanted = ['Pending', 'Completed', 'Cancelled'].includes(status) ? status : '';
      if (dates === 'range' || dates === 'asOn') date(to, 'To date');
      if (dates === 'range') {
        date(from, 'From date');
        if (from > to) fail('The From date is after the To date');
      }
      const period = dates === 'status' ? `Status: ${wanted || 'All'}` : dates === 'range' ? `${day(from)} to ${day(to)}` : `As on ${day(dates === 'asOn' ? to : today())}`;
      const only = party && party_id ? Number(party_id) : null;
      const name = only ? db.prepare(`SELECT name FROM ${party}s WHERE id=?`).get(only)?.name : '';
      return { key, title, period: name ? `${period} — ${name}` : period, ...build[key](from, to, wanted, only) };
    },
  };
};
