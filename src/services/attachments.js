'use strict';
// Files kept inside the database, so backups include them.
const path = require('node:path');
const { fail, text } = require('./util');
const { docxHtml, xlsxHtml, csvHtml, esc } = require('./officeview');

const MAX_FILES = 5;
const MAX_BYTES = 10 * 1024 * 1024;
const IMAGES = { png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', webp: 'image/webp' };
// view: how the app shows it. 'external' formats can only be opened in Word or Excel.
const VIEW = { pdf: 'pdf', docx: 'html', xlsx: 'html', csv: 'html', doc: 'external', xls: 'external' };
Object.keys(IMAGES).forEach((ext) => { VIEW[ext] = 'html'; });

const extension = (name) => path.extname(name).slice(1).toLowerCase();

const sheet = (title, body) => `<!DOCTYPE html><html><head><meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; img-src data:">
<title>${esc(title)}</title><style>
@page { size: A4; margin: 12mm; }
body { font: 12px "Segoe UI", Arial, sans-serif; margin: 12px; color: #111; }
img { max-width: 100%; height: auto; }
table { border-collapse: collapse; margin: 6px 0; }
td { border: 1px solid #999; padding: 2px 6px; vertical-align: top; }
p { margin: 3px 0; white-space: pre-wrap; }
</style></head><body>${body}</body></html>`;

// The file as it may be stored: a known type, not empty and not too large.
function checked(args) {
  const name = path.basename(text(args.name) || '').replace(/[<>:"/\\|?*\u0000-\u001f]+/g, '-').slice(-120);
  if (!VIEW[extension(name)]) fail('Only images, PDF, Word, Excel and CSV files can be attached');
  const data = Buffer.from(String(args.data || ''), 'base64');
  if (!data.length) fail(`${name} is empty`);
  if (data.length > MAX_BYTES) fail(`${name} is larger than 10 MB`);
  return { name, data };
}

function services(db) {
  const row = (id) => db.prepare('SELECT * FROM attachments WHERE id=?').get(id) || fail('File not found');

  const owner = ({ part_id, doc_id }) => {
    if (part_id) {
      db.prepare('SELECT 1 FROM parts WHERE id=?').get(part_id) || fail('Item not found');
      return ['part_id', part_id];
    }
    const doc = db.prepare('SELECT doc_type FROM documents WHERE id=?').get(doc_id || 0) || fail('Save the document first');
    if (!['ORDER', 'PO', 'ENQ'].includes(doc.doc_type)) fail('Files can be added to items, enquiries, sales orders and purchase orders');
    return ['doc_id', doc_id];
  };

  const info = (r) => ({ id: r.id, name: r.name, size: r.size, view: VIEW[extension(r.name)], created_at: r.created_at });

  return {
    'attachments.list': (args) => {
      const [key, id] = owner(args);
      return db.prepare(`SELECT id,name,size,created_at FROM attachments WHERE ${key}=? ORDER BY id`).all(id).map(info);
    },

    'attachments.add': (args) => {
      const [key, id] = owner(args);
      const { name, data } = checked(args);
      if (db.prepare(`SELECT COUNT(*) AS n FROM attachments WHERE ${key}=?`).get(id).n >= MAX_FILES) {
        fail(`No more than ${MAX_FILES} files can be attached here`);
      }
      db.prepare(`INSERT INTO attachments (${key},name,size,data) VALUES (?,?,?,?)`).run(id, name, data.length, data);
      return true;
    },

    // Another file in the same place.
    'attachments.replace': (args) => {
      row(args.id);
      const { name, data } = checked(args);
      db.prepare("UPDATE attachments SET name=?, size=?, data=?, created_at=datetime('now','localtime') WHERE id=?")
        .run(name, data.length, data, args.id);
      return true;
    },

    'attachments.remove': ({ id }) => {
      row(id);
      db.prepare('DELETE FROM attachments WHERE id=?').run(id);
      return true;
    },

    'attachments.file': ({ id }) => {
      const r = row(id);
      return { ...info(r), data: Buffer.from(r.data) };
    },
  };
}

// The printable page for a file the app can show itself (images, Word, Excel, CSV).
function attachmentHtml(file) {
  const ext = extension(file.name);
  if (IMAGES[ext]) return sheet(file.name, `<img src="data:${IMAGES[ext]};base64,${file.data.toString('base64')}" alt="">`);
  const render = { docx: docxHtml, xlsx: xlsxHtml, csv: csvHtml }[ext] || fail('This file cannot be shown here. Open it instead.');
  try {
    return sheet(file.name, render(file.data));
  } catch {
    return fail(`${file.name} could not be read. Download it and open it in its own program.`);
  }
}

module.exports = services;
Object.assign(module.exports, { attachmentHtml, MAX_FILES });
