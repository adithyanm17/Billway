'use strict';
// Management summary. Money owed and work pending are always as of today; the rest follows the period.
const { money, qty, today, fail, date } = require('./util');
const { balanceOf, progress, usedQty, invoiced } = require('./documents');

const iso = (y, m, d) => new Date(Date.UTC(y, m - 1, d)).toISOString().slice(0, 10);
const addDays = (value, days) => new Date(Date.parse(value) + days * 86400000).toISOString().slice(0, 10);

// The financial year runs April to March.
function periodRange(period, now, from, to) {
  const [y, m] = now.split('-').map(Number);
  const fy = m >= 4 ? y : y - 1;
  const monthsBack = (n) => ({ from: iso(y, m - n + 1, 1), to: now });
  switch (period) {
    case 'last-month': return { from: iso(y, m - 1, 1), to: iso(y, m, 0) };
    case '3-months': return monthsBack(3);
    case '6-months': return monthsBack(6);
    case '2-years': return monthsBack(24);
    case 'this-year': return { from: iso(fy, 4, 1), to: now };
    case 'last-year': return { from: iso(fy - 1, 4, 1), to: iso(fy, 3, 31) };
    case 'custom':
      date(from, 'From date');
      date(to, 'To date');
      if (from > to) fail('From date is after To date');
      return { from, to };
    default: return { from: iso(y, m, 1), to: now };
  }
}

function monthsBetween(from, to) {
  const out = [];
  let [y, m] = from.split('-').map(Number);
  while (out.length < 120) {
    const key = iso(y, m, 1).slice(0, 7);
    if (key > to.slice(0, 7)) break;
    out.push(key);
    [y, m] = m === 12 ? [y + 1, 1] : [y, m + 1];
  }
  return out;
}

function services(db) {
  const all = (sql, ...args) => db.prepare(sql).all(...args);
  const sum = (rows, of) => money(rows.reduce((s, r) => s + of(r), 0));
  const active = (type) => all("SELECT * FROM documents WHERE doc_type=? AND status='active'", type);

  // What is still owed on invoices or supplier receipts, and how much of it is past its due date.
  function owed(docs, now) {
    const open = docs.map((d) => ({ ...d, balance: balanceOf(db, d).balance })).filter((d) => d.balance !== 0);
    const late = open.filter((d) => d.balance > 0 && (d.due_date || d.doc_date) < now);
    return { open, total: sum(open, (d) => d.balance), overdue: sum(late, (d) => d.balance), overdue_count: late.length };
  }

  // Value of one order line not yet invoiced, with tax.
  const unbilled = (l) => {
    const left = qty(Math.max(0, l.qty - invoiced(db, l.id)));
    return left * l.rate * (1 - l.discount_pct / 100) * (1 + (l.tax_percent + l.tax2_percent) / 100);
  };

  return {
    dashboard: ({ period, from, to } = {}) => {
      const now = today();
      const range = periodRange(period, now, from, to);
      const within = (rows, a, b) => rows.filter((d) => d.doc_date >= a && d.doc_date <= b);
      const invoices = active('INVOICE');
      const receipts = active('GR');
      // Months that have started, so a future end date does not thin the average.
      const last = range.to > now && range.from <= now ? now : range.to;
      const months = monthsBetween(range.from, last);
      const previousMonth = iso(Number(now.slice(0, 4)), Number(now.slice(5, 7)) - 1, 1).slice(0, 7);
      const length = (Date.parse(last) - Date.parse(range.from)) / 86400000 + 1;

      const trend = (docs) => {
        const inRange = within(docs, range.from, range.to);
        const total = sum(inRange, (d) => d.total);
        const before = sum(within(docs, addDays(range.from, -length), addDays(range.from, -1)), (d) => d.total);
        return {
          total, average: money(total / (months.length || 1)), count: inRange.length,
          last_month: sum(docs.filter((d) => d.doc_date.startsWith(previousMonth)), (d) => d.total),
          change_pct: before > 0 ? Math.round(((total - before) / before) * 1000) / 10 : null,
          months: months.map((m) => ({ month: m, value: sum(inRange.filter((d) => d.doc_date.startsWith(m)), (d) => d.total) })),
        };
      };
      const top = (sql) => all(sql, range.from, range.to).map((r) => ({ name: r.name, value: money(r.value) }));

      const receivable = owed(invoices, now);
      const payable = owed(receipts, now);
      // Ageing of what customers owe, by days past the due date.
      const ageing = [['Not yet due', -Infinity, 0], ['1-30 days', 1, 30], ['31-60 days', 31, 60], ['61-90 days', 61, 90], ['Over 90 days', 91, Infinity]]
        .map(([name, low, high]) => ({
          name,
          value: sum(receivable.open.filter((d) => {
            const late = (Date.parse(now) - Date.parse(d.due_date || d.doc_date)) / 86400000;
            return d.balance > 0 && (low === -Infinity ? late <= high : late >= low && late <= high);
          }), (d) => d.balance),
        }));

      const weekday = (new Date(now).getUTCDay() + 6) % 7; // Monday first
      const invoicedSince = (a, b = now) => sum(within(invoices, a, b), (d) => d.total);
      const orders = active('ORDER');
      const open = orders.filter((o) => progress(db, o) === 'Pending');
      // Money that moved with customers (IN) or suppliers (OUT): bill payments and advances, less what was refunded.
      const paid = (direction) => {
        const total = (sql) => db.prepare(sql).get(direction, range.from, range.to).v;
        const bills = total(`SELECT COALESCE(SUM(CASE WHEN p.direction=(CASE d.doc_type WHEN 'INVOICE' THEN 'IN' ELSE 'OUT' END)
            THEN p.amount ELSE -p.amount END),0) AS v FROM payments p JOIN documents d ON d.id=p.doc_id
          WHERE p.status='active' AND d.doc_type=(CASE ? WHEN 'IN' THEN 'INVOICE' ELSE 'GR' END) AND p.pay_date BETWEEN ? AND ?`);
        const advances = total("SELECT COALESCE(SUM(amount),0) AS v FROM advances WHERE status='active' AND direction=? AND adv_date BETWEEN ? AND ?");
        const refunds = total(`SELECT COALESCE(SUM(u.amount),0) AS v FROM advance_uses u JOIN advances a ON a.id=u.advance_id
          WHERE u.status='active' AND u.kind='refund' AND a.direction=? AND u.use_date BETWEEN ? AND ?`);
        return money(bills + advances - refunds);
      };
      const advances = require('./advances')(db)['advances.list']();
      const unused = (direction) => sum(advances.filter((a) => a.direction === direction), (a) => a.unused);
      const out = all("SELECT * FROM documents WHERE returnable=1 AND status='active'").filter((d) => progress(db, d) === 'Pending return');
      const stock = require('./stock')(db)['stock.list']();

      return {
        range,
        today_date: now,
        receivable: { total: receivable.total, overdue: receivable.overdue, overdue_count: receivable.overdue_count, advances: unused('IN') },
        payable: { total: payable.total, overdue: payable.overdue, overdue_count: payable.overdue_count, advances: unused('OUT') },
        cash_bank: money(db.prepare(`SELECT COALESCE(SUM(CASE l.opening_type WHEN 'Dr' THEN l.opening_balance ELSE -l.opening_balance END
          + COALESCE((SELECT SUM(dr-cr) FROM voucher_entries WHERE ledger_id=l.id),0)),0) AS v
          FROM ledgers l JOIN ledger_groups g ON g.id=l.group_id WHERE g.name IN ('Cash-in-Hand','Bank Accounts')`).get().v),
        stock_value: sum(stock, (s) => s.value),
        invoiced: {
          today: invoicedSince(now), yesterday: invoicedSince(addDays(now, -1), addDays(now, -1)),
          week: invoicedSince(addDays(now, -weekday)), month: invoicedSince(`${now.slice(0, 7)}-01`),
        },
        sales: trend(invoices),
        purchases: trend(receipts),
        collected: paid('IN'),
        paid_out: paid('OUT'),
        orders: { count: within(orders, range.from, range.to).length, value: sum(within(orders, range.from, range.to), (d) => d.total) },
        to_invoice: {
          count: open.length,
          value: money(open.reduce((s, o) => s + all('SELECT * FROM doc_lines WHERE doc_id=?', o.id).reduce((t, l) => t + unbilled(l) * (1 + (o.pre_tax_percent || 0) / 100), 0), 0)),
        },
        pending_pos: active('PO').filter((p) => progress(db, p) === 'Pending').length,
        returnable: { count: out.length, overdue: out.filter((d) => d.due_date && d.due_date < now).length },
        low_stock: stock.filter((s) => s.low),
        ageing,
        top_customers: top(`SELECT party_name AS name, SUM(total) AS value FROM documents WHERE doc_type='INVOICE' AND status='active'
          AND doc_date BETWEEN ? AND ? GROUP BY party_name ORDER BY value DESC LIMIT 5`),
        top_items: top(`SELECT COALESCE(l.part_no || ' - ', '') || l.description AS name, SUM(l.amount) AS value FROM doc_lines l
          JOIN documents d ON d.id=l.doc_id WHERE d.doc_type='INVOICE' AND d.status='active' AND d.doc_date BETWEEN ? AND ?
          GROUP BY l.part_id, l.description ORDER BY value DESC LIMIT 5`),
        overdue_invoices: receivable.open.filter((d) => d.balance > 0 && (d.due_date || d.doc_date) < now)
          .sort((a, b) => b.balance - a.balance).slice(0, 8)
          .map((d) => ({ id: d.id, doc_no: d.doc_no, party_name: d.party_name, due_date: d.due_date || d.doc_date, balance: d.balance })),
        needs_setup: !db.prepare("SELECT 1 FROM settings WHERE key='company'").get(),
      };
    },
  };
}

module.exports = services;
Object.assign(module.exports, { periodRange, monthsBetween });
