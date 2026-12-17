'use strict';
// Turns attached Word (.docx), Excel (.xlsx) and CSV files into plain HTML for viewing and printing.
// Layout is simplified: text, tables, basic styling and pictures. All text is escaped.
const { unzip } = require('./zip');

const MAX_UNPACKED = 60 * 1024 * 1024; // per entry, against files that expand enormously
const MAX_ROWS = 2000;
const MAX_COLS = 60;

const esc = (value) => String(value ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const NAMED = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };
const decode = (value) => value.replace(/&(#x[0-9a-f]+|#\d+|\w+);/gi, (all, e) => {
  if (e[0] !== '#') return NAMED[e] ?? all;
  const code = e[1] === 'x' ? parseInt(e.slice(2), 16) : Number(e.slice(1));
  return code <= 0x10ffff ? String.fromCodePoint(code) : all;
});

// Enough of an XML reader for Office files: elements, attributes and text.
function parseXml(xml) {
  const root = { name: '', attrs: {}, children: [] };
  const stack = [root];
  const token = /<!--[\s\S]*?-->|<\?[\s\S]*?\?>|<(\/?)([\w:.-]+)((?:\s+[\w:.-]+\s*=\s*(?:"[^"]*"|'[^']*'))*)\s*(\/?)>|([^<]+)/g;
  let m;
  while ((m = token.exec(xml))) {
    const top = stack[stack.length - 1];
    if (m[5] !== undefined) {
      top.children.push(decode(m[5]));
    } else if (m[2]) {
      if (m[1]) {
        if (stack.length > 1) stack.pop();
        continue;
      }
      const attrs = {};
      for (const a of m[3].matchAll(/([\w:.-]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g)) attrs[a[1]] = decode(a[2] ?? a[3]);
      const node = { name: m[2].replace(/^.*:/, ''), attrs, children: [] };
      top.children.push(node);
      if (!m[4]) stack.push(node);
    }
  }
  return root;
}

const elements = (node) => node.children.filter((c) => typeof c !== 'string');
const child = (node, name) => (node ? elements(node).find((c) => c.name === name) : undefined);
function findAll(node, name, out = []) {
  elements(node).forEach((c) => {
    if (c.name === name) out.push(c);
    else findAll(c, name, out);
  });
  return out;
}
const textOf = (node) => node.children.map((c) => (typeof c === 'string' ? c : textOf(c))).join('');

function open(buffer) {
  const files = unzip(buffer, { maxOutputLength: MAX_UNPACKED });
  return (name) => (files.has(name) ? parseXml(files.get(name).toString('utf8')) : null);
}

// Relationship id -> target path inside the package.
function relations(read, file, base) {
  const rels = read(file);
  return Object.fromEntries((rels ? findAll(rels, 'Relationship') : []).map((r) => [r.attrs.Id,
    r.attrs.Target.startsWith('/') ? r.attrs.Target.slice(1) : `${base}/${r.attrs.Target}`]));
}

function docxHtml(buffer) {
  const files = unzip(buffer, { maxOutputLength: MAX_UNPACKED });
  const read = (name) => (files.has(name) ? parseXml(files.get(name).toString('utf8')) : null);
  const doc = read('word/document.xml');
  if (!doc) throw new Error('Not a Word document');
  const rels = relations(read, 'word/_rels/document.xml.rels', 'word');

  const picture = (node) => findAll(node, 'blip').map((blip) => {
    const target = rels[blip.attrs['r:embed']];
    const type = /\.(png|jpe?g|gif)$/i.exec(target || '')?.[1].toLowerCase();
    if (!type || !files.has(target)) return '';
    return `<img src="data:image/${type === 'jpg' ? 'jpeg' : type};base64,${files.get(target).toString('base64')}">`;
  }).join('');

  const run = (r) => {
    const props = child(r, 'rPr');
    const on = (name) => {
      const p = child(props, name);
      return !!p && !['0', 'false', 'none'].includes(p.attrs['w:val']);
    };
    let html = elements(r).map((c) => {
      if (c.name === 't') return esc(textOf(c));
      if (c.name === 'tab') return '&emsp;';
      if (c.name === 'br' || c.name === 'cr') return '<br>';
      if (c.name === 'drawing' || c.name === 'pict') return picture(c);
      return '';
    }).join('');
    ['b', 'i', 'u'].forEach((tag) => { if (html && on(tag)) html = `<${tag}>${html}</${tag}>`; });
    return html;
  };

  const paragraph = (p) => {
    const props = child(p, 'pPr');
    const style = child(props, 'pStyle')?.attrs['w:val'] || '';
    const align = { center: 'center', right: 'right', end: 'right', both: 'justify' }[child(props, 'jc')?.attrs['w:val']];
    const tag = /^(Heading|Title)/i.test(style) ? 'h3' : 'p';
    const bullet = child(props, 'numPr') ? '• ' : '';
    const body = findAll(p, 'r').map(run).join('');
    return `<${tag}${align ? ` style="text-align:${align}"` : ''}>${bullet}${body || '&nbsp;'}</${tag}>`;
  };

  const block = (node) => elements(node).map((c) => {
    if (c.name === 'p') return paragraph(c);
    if (c.name === 'tbl') {
      return `<table>${elements(c).filter((r) => r.name === 'tr').map((r) => `<tr>${elements(r).filter((x) => x.name === 'tc').map((cell) => {
        const span = Number(child(child(cell, 'tcPr'), 'gridSpan')?.attrs['w:val']) || 1;
        return `<td colspan="${span}">${block(cell)}</td>`;
      }).join('')}</tr>`).join('')}</table>`;
    }
    return c.name === 'sdt' || c.name === 'sdtContent' ? block(c) : '';
  }).join('');

  return block(findAll(doc, 'body')[0] || doc);
}

const columnIndex = (ref) => [...ref.replace(/\d+/g, '')].reduce((n, c) => n * 26 + c.charCodeAt(0) - 64, 0) - 1;
const excelDate = (serial) => new Date(Math.round((serial - 25569) * 86400000)).toISOString().slice(0, 10).split('-').reverse().join('-');

function gridHtml(rows) {
  const width = Math.min(MAX_COLS, Math.max(1, ...rows.map((r) => r.length)));
  return `<table>${rows.slice(0, MAX_ROWS).map((r) => `<tr>${Array.from({ length: width }, (_, i) => `<td>${esc(r[i])}</td>`).join('')}</tr>`).join('')}</table>
    ${rows.length > MAX_ROWS ? `<p>Only the first ${MAX_ROWS} rows are shown. Download the file to see the rest.</p>` : ''}`;
}

function xlsxHtml(buffer) {
  const read = open(buffer);
  const book = read('xl/workbook.xml');
  if (!book) throw new Error('Not an Excel workbook');
  const rels = relations(read, 'xl/_rels/workbook.xml.rels', 'xl');
  const strings = read('xl/sharedStrings.xml');
  const shared = strings ? findAll(strings, 'si').map((si) => findAll(si, 't').map(textOf).join('')) : [];

  // Which cell styles show a number as a date.
  const styles = read('xl/styles.xml');
  const custom = Object.fromEntries((styles ? findAll(styles, 'numFmt') : []).map((f) => [f.attrs.numFmtId, f.attrs.formatCode]));
  const formats = child(child(styles || { children: [] }, 'styleSheet'), 'cellXfs');
  const isDate = (formats ? elements(formats) : []).map((xf) => {
    const id = Number(xf.attrs.numFmtId);
    return (id >= 14 && id <= 22) || /[dy]/i.test(String(custom[id] || '').replace(/"[^"]*"|\[[^\]]*\]/g, ''));
  });

  return findAll(book, 'sheet').map((s) => {
    const sheet = read(rels[s.attrs['r:id']]);
    if (!sheet) return '';
    const rows = [];
    findAll(sheet, 'row').slice(0, MAX_ROWS + 1).forEach((row, i) => {
      const at = Math.min((Number(row.attrs.r) || i + 1) - 1, MAX_ROWS);
      rows[at] = [];
      elements(row).forEach((c, j) => {
        const col = c.attrs.r ? columnIndex(c.attrs.r) : j;
        if (col >= MAX_COLS) return;
        const raw = child(c, 'v') ? textOf(child(c, 'v')) : '';
        let value = raw;
        if (c.attrs.t === 's') value = shared[Number(raw)] ?? '';
        else if (c.attrs.t === 'inlineStr') value = findAll(c, 't').map(textOf).join('');
        else if (c.attrs.t === 'b') value = raw === '1' ? 'TRUE' : 'FALSE';
        else if (raw !== '' && isDate[Number(c.attrs.s)]) value = excelDate(Number(raw));
        else if (raw !== '' && !c.attrs.t) value = String(Math.round(Number(raw) * 1e6) / 1e6);
        rows[at][col] = value;
      });
    });
    return `<h3>${esc(s.attrs.name)}</h3>${gridHtml(Array.from(rows, (r) => r || []))}`;
  }).join('');
}

function csvHtml(buffer) {
  const rows = [[]];
  let value = '';
  let quoted = false;
  const text = buffer.toString('utf8').replace(/^﻿/, '');
  for (let i = 0; i < text.length; i += 1) {
    const c = text[i];
    if (quoted) {
      if (c === '"' && text[i + 1] === '"') { value += '"'; i += 1; } else if (c === '"') quoted = false; else value += c;
    } else if (c === '"') quoted = true;
    else if (c === ',' || c === '\n') {
      rows[rows.length - 1].push(value);
      value = '';
      if (c === '\n') rows.push([]);
    } else if (c !== '\r') value += c;
  }
  if (value) rows[rows.length - 1].push(value);
  return gridHtml(rows.filter((r) => r.length));
}

module.exports = { docxHtml, xlsxHtml, csvHtml, esc };
