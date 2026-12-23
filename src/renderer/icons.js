'use strict';
// Menu icons, drawn as 24x24 line art.
const ICON_PATHS = {
  dashboard: 'M3 3h8v8H3zM13 3h8v5h-8zM13 12h8v9h-8zM3 15h8v6H3z',
  enquiries: 'M11 4a7 7 0 1 0 0 14 7 7 0 0 0 0-14zM16 16l5 5M9.500 9.500a1.800 1.800 0 1 1 2.500 1.700c-.6.300-1 .8-1 1.500M11 14.600v.1',
  quotes: 'M6 3h9l4 4v14H6zM15 3v4h4M9 12h7M9 16h5',
  orders: 'M9 4h6v3H9zM9 5H5v16h14V5h-4M9 13l2 2 4-4',
  invoices: 'M5 3h14v18l-2.3-1.5L14.4 21 12 19.500 9.6 21l-2.3-1.500L5 21zM9 8h6M9 12h6M9 16h3',
  'purchase-orders': 'M3 4h2l2.5 11h10L20 7H6M9 20a1 1 0 1 0 0-.1M17 20a1 1 0 1 0 0-.1',
  receipts: 'M2 6h12v10H2zM14 9h4l4 4v3h-8M6.5 18a1.5 1.5 0 1 0 0-.1M17 18a1.5 1.5 0 1 0 0-.1',
  stock: 'M12 3l9 4.5v9L12 21l-9-4.5v-9zM3 7.5l9 4.5 9-4.500M12 12v9',
  scrap: 'M4 7h16M9 7V4h6v3M6 7l1 14h10l1-14M10 11v6M14 11v6',
  challans: 'M6 3h9l4 4v14H6zM9 13h7M13 10l3 3-3 3',
  proforma: 'M5 3h14v18l-2.3-1.5L14.4 21 12 19.500 9.6 21l-2.3-1.500L5 21zM10 8h3a2 2 0 0 1 0 4h-3zM10 8v9',
  advances: 'M12 3v12M8 11l4 4 4-4M4 17v3h16v-3',
  'purchase-history': 'M12 7v5l3 2M4 12a8 8 0 1 0 2.3-5.700M4 4v4h4',
  movements: 'M7 4v13M3 8l4-4 4 4M17 20V7M13 16l4 4 4-4',
  bell: 'M6 9a6 6 0 0 1 12 0c0 6 2 7 2 8H4c0-1 2-2 2-8M10 20a2 2 0 0 0 4 0',
  payments: 'M3 6h18v12H3zM3 10h18M6 15h5',
  'credit-notes': 'M6 3h9l4 4v14H6zM9 13h7',
  'debit-notes': 'M6 3h9l4 4v14H6zM9 13h7M12.5 9.500v7',
  'supplier-debit-notes': 'M9 7L4 12l5 5M4 12h11a5 5 0 0 1 5 5v2',
  ledgers: 'M5 4a2 2 0 0 1 2-2h12v18H7a2 2 0 0 0-2 2zM5 4v18M9 7h6',
  vouchers: 'M3 7h18v3a2 2 0 0 0 0 4v3H3v-3a2 2 0 0 0 0-4zM14 7v10',
  'trial-balance': 'M12 3v18M5 6h14M5 6l-3 7h6zM19 6l-3 7h6zM8 21h8',
  reports: 'M4 3v18h17M8 17v-6M12.500 17V7M17 17v-9',
  customers: 'M9 11a4 4 0 1 0 0-8 4 4 0 0 0 0 8zM2 21a7 7 0 0 1 14 0M17 4a4 4 0 0 1 0 7M18 14.500a6 6 0 0 1 4 6',
  suppliers: 'M3 21V9l6 4V9l6 4V4h6v17zM7 17h2M13 17h2',
  parts: 'M12 9a3 3 0 1 0 0 6 3 3 0 0 0 0-6zM12 2v3M12 19v3M2 12h3M19 12h3M4.900 4.900L7 7M17 17l2.100 2.100M4.900 19.100L7 17M17 7l2.100-2.100',
  settings: 'M4 6h10M18 6h2M4 12h2M10 12h10M4 18h8M16 18h4M16 4v4M8 10v4M14 16v4',
  update: 'M12 4v11M7 11l5 5 5-5M5 20h14',
  lock: 'M5 11h14v10H5zM8 11V7a4 4 0 0 1 8 0v4',
};

function icon(name) {
  const NS = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(NS, 'svg');
  Object.entries({ viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor', 'stroke-width': '1.8',
    'stroke-linecap': 'round', 'stroke-linejoin': 'round', 'aria-hidden': 'true' }).forEach(([k, v]) => svg.setAttribute(k, v));
  const path = document.createElementNS(NS, 'path');
  path.setAttribute('d', ICON_PATHS[name] || '');
  svg.append(path);
  return svg;
}
