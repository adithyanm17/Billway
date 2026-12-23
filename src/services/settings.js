'use strict';
const { tx } = require('./db');
const { fail, text, num, financialYear, today } = require('./util');

const COMPANY_FIELDS = ['name', 'address', 'city', 'state', 'state_code', 'pincode', 'phone', 'email',
  'website', 'gstin', 'pan', 'bank_holder', 'bank_name', 'bank_account', 'bank_ifsc', 'bank_branch', 'signatory_name'];
const IMAGE_KEYS = ['logo', 'seal', 'signature'];
const TERM_TYPES = ['QUOTE', 'ORDER', 'PO', 'GR', 'INVOICE', 'CN', 'DN', 'SDN', 'DC', 'PI'];
const MAX_IMAGE = 2 * 1024 * 1024;
const MAX_LOGOS = 4;
// Offered until the user sets their own list.
const DEFAULT_TAXES = [0, 5, 12, 18, 28].map((rate) => ({ name: `GST ${rate}%`, rate, type: 'gst', description: '' }));

const checkImage = (dataUrl) => {
  if (!/^data:image\/(png|jpeg);base64,[A-Za-z0-9+/=]+$/.test(dataUrl || '')) fail('Choose a PNG or JPG image');
  if (dataUrl.length > MAX_IMAGE * 1.4) fail('Image must be smaller than 2 MB');
};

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
    options: { round_off: true, print_seal: true, print_signature: true, quote_photos: true, photo_mm: 20, notify: true, notify_days: 3, ...read('options', {}) },
    taxes: read('taxes', DEFAULT_TAXES),
    logos: read('logos', { enabled: false, list: [] }),
    theme: read('theme', null),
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
        checkImage(dataUrl);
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

    // Only the options that are given change.
    'settings.saveOptions': (data) => {
      const options = get().options;
      ['round_off', 'print_seal', 'print_signature', 'quote_photos', 'notify'].forEach((k) => { if (data[k] !== undefined) options[k] = !!data[k]; });
      if (data.photo_mm !== undefined) options.photo_mm = Math.round(num(data.photo_mm, 'Photo width', { min: 10, max: 80 }));
      if (data.notify_days !== undefined) options.notify_days = Math.round(num(data.notify_days, 'Days before due', { max: 90 }));
      write('options', options);
      return options;
    },

    // Portrait or landscape, remembered for each kind of printout.
    'settings.setOrientation': ({ key, landscape }) => {
      const options = get().options;
      options.orientation = { ...options.orientation, [text(key) || fail('Nothing to set')]: landscape ? 'landscape' : 'portrait' };
      write('options', options);
      return true;
    },

    'settings.saveTaxes': ({ rows }) => {
      const names = new Set();
      const taxes = (rows || []).filter((r) => text(r.name) || text(r.rate)).map((r) => {
        const name = text(r.name) || fail('Every tax needs a name');
        if (names.has(name.toLowerCase())) fail(`Tax "${name}" is entered twice`);
        names.add(name.toLowerCase());
        return { name, rate: num(r.rate, `${name} rate`, { max: 100 }), type: ['other', 'before'].includes(r.type) ? r.type : 'gst', description: text(r.description) || '' };
      });
      write('taxes', taxes);
      return taxes;
    },

    // Kept with the data as well as on this computer, so that a backup carries it.
    'settings.saveTheme': ({ theme }) => { write('theme', text(theme)); return true; },

    // Further logos for the printed header. The company logo stays at the top left.
    'settings.saveLogos': ({ enabled, list }) => {
      if ((list || []).length > MAX_LOGOS) fail(`At most ${MAX_LOGOS} extra logos`);
      const logos = { enabled: !!enabled, list: (list || []).map((l) => { checkImage(l.data); return { data: l.data, position: l.position === 'left' ? 'left' : 'right' }; }) };
      write('logos', logos);
      return logos;
    },

    'numbering.list': () => db.prepare('SELECT * FROM number_series ORDER BY rowid').all().map((s) => {
      const period = s.yearly ? financialYear(today()) : 'all';
      const c = db.prepare('SELECT next_no FROM number_counters WHERE doc_type=? AND period=?').get(s.doc_type, period);
      return { ...s, next_no: c ? c.next_no : 1 };
    }),

    // What the next saved document will be numbered. Looking does not use the number up.
    'numbering.next': ({ series, doc_type, doc_date }) => {
      const s = db.prepare('SELECT * FROM number_series WHERE doc_type=?').get(series) || fail('Unknown number series');
      const isoDate = /^\d{4}-\d{2}-\d{2}$/.test(doc_date || '') ? doc_date : today();
      const row = db.prepare('SELECT next_no FROM number_counters WHERE doc_type=? AND period=?').get(series, s.yearly ? financialYear(isoDate) : 'all');
      const used = db.prepare('SELECT 1 FROM documents WHERE doc_type=? AND doc_no=?');
      let seq = row ? row.next_no : 1;
      while (used.get(doc_type, formatNumber(s, isoDate, seq))) seq += 1;
      return formatNumber(s, isoDate, seq);
    },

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
  return formatNumber(s, isoDate, seq);
};

const formatNumber = (s, isoDate, seq) => s.format
    .replaceAll('{FY}', financialYear(isoDate))
    .replaceAll('{YYYY}', isoDate.slice(0, 4))
    .replaceAll('{MM}', isoDate.slice(5, 7))
    .replaceAll('{SEQ}', String(seq).padStart(s.padding, '0'));
