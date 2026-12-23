'use strict';
// The bell at the top right, and the pop-up for orders and payments that are due.

let dueItems = [];
const announced = new Set(); // each item pops up once each time the app is run
const bell = h('button', { type: 'button', class: 'bell', 'aria-label': 'Notifications', onclick: () => showDue(dueItems) });

const dueWhen = (n) => (n.days < 0 ? `${-n.days} day${n.days === -1 ? '' : 's'} late` : n.days === 0 ? 'Due today' : `In ${n.days} day${n.days === 1 ? '' : 's'}`);

const dueRow = (n, done) => h('div', { onclick: () => { done(); editDocument(n.doc_type, { id: n.id }); } },
  h('span', null, `${n.what}: ${n.doc_no}`, h('small', null, `${n.party}  •  ₹ ${inr(n.amount)}  •  ${day(n.due)}`)),
  h('span', { class: n.days <= 0 ? 'late' : null }, dueWhen(n)));

function showDue(items) {
  hideDuePopup();
  let dlg;
  const done = () => { dlg.close(); dlg.remove(); };
  const body = h('div', { class: 'due-list' }, items.length ? items.map((n) => dueRow(n, done)) : h('p', { class: 'muted' }, 'Nothing is due soon.'));
  dlg = modal('Notifications', body, null);
}

function hideDuePopup() {
  document.querySelector('.due-popup')?.remove();
}

function popup(fresh) {
  hideDuePopup();
  const box = h('div', { class: 'card due-popup', role: 'alert' },
    h('h3', null, `${fresh.length} due or coming due`),
    h('div', { class: 'due-list' }, fresh.slice(0, 5).map((n) => dueRow(n, hideDuePopup))),
    h('div', { class: 'actions' }, h('button', { type: 'button', onclick: hideDuePopup }, 'Close'),
      h('button', { type: 'button', class: 'primary', onclick: () => showDue(dueItems) }, 'View all')));
  document.body.append(box);
  // Also as a Windows notification, for when the window is behind others.
  new Notification('BillWay', { body: fresh.slice(0, 3).map((n) => `${n.what} ${n.doc_no}: ${dueWhen(n)}`).join('\n') });
}

async function refreshBell(mayPopUp) {
  if (document.body.classList.contains('locked')) return;
  const { enabled, items } = await api('notifications.list');
  dueItems = items;
  bell.replaceChildren(icon('bell'), 'Notifications', ...(items.length ? [h('span', { class: 'count' }, items.length)] : []));
  const fresh = items.filter((n) => !announced.has(n.key));
  if (!enabled || !mayPopUp || !fresh.length) return;
  fresh.forEach((n) => announced.add(n.key));
  popup(fresh);
}
setInterval(() => refreshBell(true), 15 * 60 * 1000);
