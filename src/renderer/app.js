'use strict';

const NAV = [
  ['', [['dashboard', 'Overview']]],
  ['Sales', [['enquiries', 'Enquiries'], ['quotes', 'Quotations'], ['orders', 'Sales Orders'], ['proforma', 'Proforma Invoices'], ['invoices', 'Invoices']]],
  ['Purchase', [['purchase-orders', 'Purchase Orders'], ['receipts', 'Goods Receipts'], ['purchase-history', 'Purchase History']]],
  ['Stock', [['stock', 'Stock'], ['movements', 'Material Transactions'], ['scrap', 'Scrap'], ['challans', 'Delivery Challans']]],
  ['Accounts', [['payments', 'Payments'], ['advances', 'Advances'], ['credit-notes', 'Credit Notes'], ['debit-notes', 'Debit Notes (Cust.)'],
    ['supplier-debit-notes', 'Debit Notes (Supp.)'], ['ledgers', 'Ledgers'], ['vouchers', 'Vouchers'], ['trial-balance', 'Trial Balance']]],
  ['Reports', [['reports', 'Financial Reports']]],
  ['Masters', [['customers', 'Customers'], ['suppliers', 'Suppliers'], ['parts', 'Items']]],
  ['', [['settings', 'Settings']]],
];

const navEl = document.getElementById('nav');
const brand = h('div', { class: 'brand' });
const menuSearch = h('input', { type: 'search', class: 'menu-search', placeholder: 'Search menu', 'aria-label': 'Search menu' });

// The uploaded company logo heads the menu; until then the BillWay logo does.
let shownLogo;
function showBrand(logo) {
  if (logo === shownLogo) return; // redrawing on every screen change would make it flicker
  shownLogo = logo;
  brand.classList.toggle('company', !!logo);
  brand.replaceChildren(...(logo ? [h('img', { src: logo, alt: 'Company logo' })] : [h('img', { src: 'logo.png', alt: '' }), 'BillWay']));
}
// The company logo replaces the BillWay one on the start screen, the login screen and the tab too.
let companyBrand = { logo: null, name: '' };
async function refreshBrand() {
  companyBrand = await api('auth.brand');
  if (companyBrand.theme) applyTheme(companyBrand.theme); // a restored backup brings its theme
  showBrand(companyBrand.logo);
  document.querySelector('link[rel="icon"]').href = companyBrand.logo || 'logo.png';
  const splash = document.getElementById('splash');
  // The company logo takes the centre; the animated BillWay mark stays beneath it as a signature.
  if (splash && companyBrand.logo) {
    const img = splash.querySelector('img');
    img.src = companyBrand.logo;
    img.hidden = false;
    splash.classList.add('branded');
  }
}
showBrand(null);

document.body.append(bell); // fixed at the top right of every screen
navEl.append(brand, menuSearch, ...NAV.flatMap(([group, items]) => [
  group ? h('h4', null, group) : h('h4'),
  ...items.map(([route, label]) => h('a', {
    href: `#${route}`,
    draggable: 'false',
    // Clicking the current section again returns to its list.
    onclick: () => {
      fromMenu = true;
      if (location.hash === `#${route}`) navigate();
    },
  }, icon(route), label)),
]));

// Show only the menu entries whose name, or group name, contains what was typed.
function filterMenu() {
  const q = menuSearch.value.trim().toLowerCase();
  let at = 0;
  const links = [...navEl.querySelectorAll('a:not([href="#lock"], [href="#update"])')];
  const headings = [...navEl.querySelectorAll('h4')];
  NAV.forEach(([group, items], i) => {
    const shown = items.map(([, label]) => !q || `${group} ${label}`.toLowerCase().includes(q));
    shown.forEach((yes) => { links[at++].hidden = !yes; });
    headings[i].hidden = !shown.some(Boolean);
  });
}
menuSearch.addEventListener('input', filterMenu);
menuSearch.addEventListener('keydown', (e) => {
  if (e.key === 'Escape') { menuSearch.value = ''; filterMenu(); }
  if (e.key !== 'Enter') return;
  const first = navEl.querySelector('a:not([hidden], [href="#lock"], [href="#update"])');
  if (!first) return;
  menuSearch.value = '';
  filterMenu();
  first.click();
});

// Each menu entry remembers what was open in it, until its own entry is clicked again.
let onSection = null; // the entry the screen on show belongs to
let fromMenu = false;
const kept = new Map();
const forgetScreens = () => kept.clear();

function leaveScreen(next) {
  if (!onSection || onSection === next || !onShow.reopen) return;
  kept.set(onSection, { ...onShow, nodes: [...$main.childNodes], scroll: $main.scrollTop });
}

function openSection(route, back) {
  const view = VIEWS[route] || VIEWS.dashboard;
  if (!back) return view();
  // Unfinished typing comes back exactly as it was; otherwise it is opened again, up to date.
  if (!back.dirty) return back.reopen().catch(() => view());
  onShow = back;
  $main.replaceChildren(...back.nodes);
  $main.scrollTop = back.scroll;
  return null;
}

// Documents open from other screens too, so they set the menu highlight themselves.
function highlight(route) {
  onSection = route;
  navEl.querySelectorAll('a').forEach((a) => a.classList.toggle('active', a.getAttribute('href') === `#${route}`));
}

async function navigate() {
  const menu = fromMenu;
  fromMenu = false;
  const lock = await api('auth.status');
  await refreshBrand();
  document.body.classList.toggle('locked', !lock.unlocked);
  lockLink.hidden = !lock.enabled;
  document.querySelectorAll('dialog').forEach((d) => d.remove());
  if (!lock.unlocked) { forgetScreens(); onSection = null; hideDuePopup(); loginScreen(lock); return; }
  const needed = (await api('setup.status')).needed;
  // Asked once, before anything else, where the data is to be kept.
  if (!(await api('native.dataLocation')).asked) {
    document.body.classList.add('locked');
    forgetScreens();
    onSection = null;
    locationStep(navigate);
    return;
  }
  if (needed) {
    document.body.classList.add('locked'); // no menu until setup is finished
    forgetScreens();
    onSection = null;
    setupScreen();
    return;
  }
  const route = location.hash.slice(1) || 'dashboard';
  const back = menu && onSection !== route ? kept.get(route) : null;
  leaveScreen(route);
  kept.delete(route);
  highlight(route);
  openSection(route, back);
  refreshBell(true);
}

const lockLink = h('a', {
  href: '#lock', draggable: 'false', hidden: true,
  onclick: async (e) => { e.preventDefault(); await api('auth.lock'); navigate(); },
}, icon('lock'), 'Lock');
navEl.append(lockLink);

const UPDATE_MESSAGES = {
  current: () => 'You have the latest version.',
  downloading: (v) => `Downloading version ${v}. You will be asked to install it when it is ready.`,
  ready: (v) => `Version ${v} is ready to install.`,
  none: () => 'No update has been published yet.',
  offline: () => 'Could not check for updates. Check the internet connection and try again.',
  unsupported: () => 'Updates work only in the installed app.',
};
async function checkForUpdates() {
  const found = await api('native.checkUpdate');
  toast(UPDATE_MESSAGES[found.status](found.version));
}
// The last entry of the menu.
navEl.append(h('a', {
  href: '#update', draggable: 'false',
  onclick: (e) => { e.preventDefault(); checkForUpdates(); },
}, icon('update'), 'Check for updates'));
// Dropping a file or link on the window must not do anything either.
['dragstart', 'drop', 'dragover'].forEach((type) => window.addEventListener(type, (e) => {
  if (type !== 'dragstart' || !e.target.closest?.('input, textarea')) e.preventDefault();
}));

window.addEventListener('hashchange', navigate);
// The start-up animation is removed once it has played.
document.getElementById('splash').addEventListener('animationend', (e) => { if (e.animationName === 'splash-out') e.currentTarget.remove(); });
navigate();
