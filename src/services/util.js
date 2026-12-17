'use strict';

class UserError extends Error {}
const fail = (msg) => { throw new UserError(msg); };

const round = (n, dp) => {
  const f = 10 ** dp;
  return Math.round((Number(n) + Number.EPSILON * Math.sign(n)) * f) / f;
};
const money = (n) => round(n || 0, 2);
const qty = (n) => round(n || 0, 3);

const text = (v) => (v === undefined || v === null ? null : String(v).trim() || null);

function num(v, label, { min = 0, max = 1e12 } = {}) {
  const n = v === '' || v === undefined || v === null ? 0 : Number(v);
  if (!Number.isFinite(n) || n < min || n > max) fail(`${label} is not a valid number`);
  return n;
}

function date(v, label) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(v || '') || Number.isNaN(Date.parse(v))) fail(`${label} is required`);
  return v;
}

// Indian financial year, April to March: 2026-12-16 -> "26-27"
function financialYear(iso) {
  const y = Number(iso.slice(0, 4));
  const start = Number(iso.slice(5, 7)) >= 4 ? y : y - 1;
  return `${String(start).slice(2)}-${String(start + 1).slice(2)}`;
}

const today = () => {
  const d = new Date();
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
};

module.exports = { UserError, fail, round, money, qty, text, num, date, financialYear, today };
