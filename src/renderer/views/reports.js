'use strict';

const financialYearStart = () => {
  const now = today();
  const year = Number(now.slice(0, 4)) - (Number(now.slice(5, 7)) < 4 ? 1 : 0);
  return `${year}-04-01`;
};
const reportState = { key: 'profit-loss', from: null, to: null, status: 'Pending', party: { customer: '', supplier: '' } };

VIEWS.reports = async () => {
  const list = await api('reports.list');
  reportState.from ||= financialYearStart();
  reportState.to ||= today();
  const chosen = list.find((r) => r.key === reportState.key);
  const parties = chosen.party ? await api('masters.list', { kind: `${chosen.party}s` }) : [];
  const args = { key: chosen.key, from: reportState.from, to: reportState.to, status: reportState.status,
    party_id: reportState.party[chosen.party] || null };
  const partyFilter = chosen.party ? h('select', { 'aria-label': 'Report party', style: 'width:auto',
    onchange: (e) => { reportState.party[chosen.party] = e.target.value; VIEWS.reports(); } },
  h('option', { value: '' }, `All ${chosen.party}s`), parties.map((p) => h('option', { value: p.id }, p.name))) : null;
  if (partyFilter) partyFilter.value = reportState.party[chosen.party];
  const report = await api('reports.run', args);

  const ranged = chosen.dates === 'range' || chosen.dates === 'asOn';
  const statusFilter = h('select', { 'aria-label': 'Report status', style: 'width:auto', onchange: (e) => { reportState.status = e.target.value; VIEWS.reports(); } },
    [['', 'All'], ['Pending', 'Pending'], ['Completed', 'Completed'], ['Cancelled', 'Cancelled']].map(([v, t]) => h('option', { value: v }, t)));
  statusFilter.value = reportState.status;
  const dates = h('div', { class: 'bar' }, partyFilter,
    chosen.dates === 'status' ? ['Status', statusFilter] : null,
    chosen.dates === 'range' ? ['From', h('input', { type: 'date', name: 'from', value: reportState.from, style: 'width:auto', 'aria-label': 'From' })] : null,
    ranged ? [chosen.dates === 'asOn' ? 'As on' : 'To', h('input', { type: 'date', name: 'to', value: reportState.to, style: 'width:auto', 'aria-label': 'To' })] : null,
    ranged ? h('button', { onclick: () => { Object.assign(reportState, values(dates)); VIEWS.reports(); } }, 'Show') : null);

  const rows = report.rows.map((row) => (Array.isArray(row) ? { cells: row } : row));
  const body = h('table', { class: 'report' },
    h('thead', null, h('tr', null, report.columns.map((c) => h('th', { class: c.num ? 'n' : null }, c.label)))),
    h('tbody', null, rows.map((row) => h('tr', { class: row.bold ? 'bold' : null },
      row.cells.map((v, i) => h('td', { class: report.columns[i].num ? 'n' : null },
        report.columns[i].num && !report.columns[i].qty && typeof v === 'number' ? inr(v) : v))))));

  const excel = () => ({ name: report.title, columns: report.columns.map((c) => c.label), rows: report.rows });
  show(h('div', { class: 'bar' }, h('h1', null, 'Financial Reports'),
    h('button', { onclick: () => preview({ kind: 'report', ...args }) }, 'Print / PDF'),
    excelButton(`${report.title} ${report.period}`, excel, 'primary')),
  h('div', { class: 'report-list' }, list.map((r) => h('button', {
    class: r.key === chosen.key ? 'on' : null,
    onclick: () => { reportState.key = r.key; VIEWS.reports(); },
  }, r.title))),
  dates, h('h3', null, `${report.title} — ${report.period}`), body,
  rows.length ? [] : h('p', { class: 'muted' }, 'Nothing to report for this period.'),
  report.note ? h('p', { class: 'muted' }, report.note) : []);
};
