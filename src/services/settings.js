'use strict';
const { tx } = require('./db');
const { fail, text, num, financialYear, today } = require('./util');

const COMPANY_FIELDS = ['name', 'address', 'city', 'state', 'state_code', 'pincode', 'phone', 'email',
  'website', 'gstin', 'pan', 'bank_holder', 'bank_name', 'bank_account', 'bank_ifsc', 'bank_branch', 'signatory_name'];
const IMAGE_KEYS = ['logo', 'seal', 'signature'];
const TERM_TYPES = ['QUOTE', 'ORDER', 'PO', 'GR', 'INVOICE', 'CN', 'DN', 'SDN', 'DC', 'PI'];
const MAX_IMAGE = 2 * 1024 * 1024;

module.exports = (db) => {
  const read = (key, fallback) => {
    const row = db.prepare('SELECT value FROM settings WHERE key=?').get(key);
    return row ? JSON.parse(row.value) : fallback;
  };
  const write = (key, value) => db.prepare(
    'INSERT INTO settings (key,value) VALUES (?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value',
  ).run(key, JSON.stringify(value));

  const get = () => ({
    company: read('company', {}),
    images: Object.fromEntries(IMAGE_KEYS.map((k) => [k, read(`image_${k}`, null)])),
    terms: read('terms', {}),
    options: { round_off: true, print_seal: true, print_signature: true, ...read('options', {}) },
  });

  return {
    'settings.get': get,

    'settings.saveCompany': (data) => {
      const company = {};
      COMPANY_FIELDS.forEach((f) => { company[f] = text(data[f]) || ''; });
      if (!company.name) fail('Company name is required');
      company.gstin = company.gstin.toUpperCase();
      write('company', company);
      return company;
    },

    'settings.saveImage': ({ key, dataUrl }) => {
      if (!IMAGE_KEYS.includes(key)) fail('Unknown image');
      if (dataUrl !== null) {
        if (!/^data:image\/(png|jpeg);base64,[A-Za-z0-9+/=]+$/.test(dataUrl)) fail('Choose a PNG or JPG image');
        if (dataUrl.length > MAX_IMAGE * 1.4) fail('Image must be smaller than 2 MB');
      }
      write(`image_${key}`, dataUrl);
      return true;
    },

    'settings.saveTerms': (data) => {
      const terms = {};
      TERM_TYPES.forEach((t) => { terms[t] = text(data[t]) || ''; });
      write('terms', terms);
      return terms;
    },

    'settings.saveOptions': (data) => {
      const options = {
        round_off: !!data.round_off, print_seal: !!data.print_seal, print_signature: !!data.print_signature,
      };
      write('options', options);
      return options;
    },

    'numbering.list': () => db.prepare('SELECT * FROM number_series ORDER BY rowid').all().map((s) => {
      const period = s.yearly ? financialYear(today()) : 'all';
      const c = db.prepare('SELECT next_no FROM number_counters WHERE doc_type=? AND period=?').get(s.doc_type, period);
      return { ...s, next_no: c ? c.next_no : 1 };
    }),

    'numbering.save': ({ rows }) => tx(db, () => {
      rows.forEach((r) => {
        const format = text(r.format) || '';
        if (!format.includes('{SEQ}')) fail(`${r.doc_type}: the format must contain {SEQ}`);
        const yearly = r.yearly ? 1 : 0;
        // Without the year in the number, restarting every year would repeat numbers.
        if (yearly && !/\{FY\}|\{YYYY\}/.test(format)) {
          fail(`${r.doc_type}: add {FY} or {YYYY} to the format, or turn off yearly restart`);
        }
        const padding = num(r.padding, 'Digits', { min: 1, max: 10 });
        db.prepare('UPDATE number_series SET format=?, padding=?, yearly=? WHERE doc_type=?')
          .run(format, padding, yearly, r.doc_type);
        const period = yearly ? financialYear(today()) : 'all';
        db.prepare(`INSERT INTO number_counters (doc_type,period,next_no) VALUES (?,?,?)
          ON CONFLICT(doc_type,period) DO UPDATE SET next_no=excluded.next_no`)
          .run(r.doc_type, period, num(r.next_no, 'Next number', { min: 1 }));
      });
      return true;
    }),
  };
};

// Allocate the next number. Call inside the transaction that saves the document.
module.exports.nextNumber = (db, docType, isoDate) => {
  const s = db.prepare('SELECT * FROM number_series WHERE doc_type=?').get(docType);
  const period = s.yearly ? financialYear(isoDate) : 'all';
  const row = db.prepare('SELECT next_no FROM number_counters WHERE doc_type=? AND period=?').get(docType, period);
  const seq = row ? row.next_no : 1;
  db.prepare(`INSERT INTO number_counters (doc_type,period,next_no) VALUES (?,?,?)
    ON CONFLICT(doc_type,period) DO UPDATE SET next_no=excluded.next_no`).run(docType, period, seq + 1);
  return s.format
    .replaceAll('{FY}', financialYear(isoDate))
    .replaceAll('{YYYY}', isoDate.slice(0, 4))
    .replaceAll('{MM}', isoDate.slice(5, 7))
    .replaceAll('{SEQ}', String(seq).padStart(s.padding, '0'));
};
