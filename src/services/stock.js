'use strict';
const { tx } = require('./db');
const { fail, qty, money, num, date, text } = require('./util');

const onHand = (db, partId) => qty(db.prepare('SELECT COALESCE(SUM(qty),0) AS q FROM stock_moves WHERE part_id=?')
  .get(partId).q);

const addMove = (db, m) => db.prepare(`INSERT INTO stock_moves (part_id,move_date,qty,unit_cost,reason,doc_id,note)
  VALUES (?,?,?,?,?,?,?)`).run(m.part_id, m.move_date, qty(m.qty), money(m.unit_cost), m.reason, m.doc_id ?? null, m.note ?? null);

// Average purchase cost of what was received or added (cancelled entries net out).
const AVG_COST = `(SELECT SUM(m.qty*m.unit_cost)/NULLIF(SUM(m.qty),0) FROM stock_moves m
  WHERE m.part_id=p.id AND m.unit_cost>0 AND m.reason IN ('GR','ADJUST','REVERSE GR'))`;

function avgCost(db, partId) {
  const row = db.prepare(`SELECT ${AVG_COST} AS cost, p.purchase_rate FROM parts p WHERE p.id=?`).get(partId);
  return money(row.cost > 0 ? row.cost : row.purchase_rate);
}

function services(db) {
  return {
    'stock.scrap': ({ id, part_id, qty: amount, reason, scrap_date }) => tx(db, () => {
      // Editing an entry puts its quantity back first, then scraps the corrected one.
      if (id) {
        const was = db.prepare("SELECT * FROM scrap WHERE id=? AND status='active'").get(id) || fail('A restored entry cannot be changed');
        addMove(db, { part_id: was.part_id, move_date: was.scrap_date, qty: was.qty, unit_cost: 0, reason: 'SCRAP RESTORED', note: was.reason });
      }
      const part = db.prepare('SELECT * FROM parts WHERE id=?').get(part_id) || fail('Choose an item');
      if (!part.track_stock) fail('This item does not keep stock');
      date(scrap_date, 'Date');
      const q = qty(num(amount, 'Quantity'));
      if (q <= 0) fail('Enter the quantity to scrap');
      const why = text(reason) || fail('Enter the reason for scrapping');
      const available = onHand(db, part.id);
      if (q > available) fail(`Only ${available} ${part.uom} of ${part.part_no} is in stock`);
      const cost = avgCost(db, part.id);
      if (id) db.prepare('UPDATE scrap SET part_id=?, scrap_date=?, qty=?, unit_cost=?, reason=? WHERE id=?').run(part.id, scrap_date, q, cost, why, id);
      else db.prepare('INSERT INTO scrap (part_id,scrap_date,qty,unit_cost,reason) VALUES (?,?,?,?,?)').run(part.id, scrap_date, q, cost, why);
      addMove(db, { part_id: part.id, move_date: scrap_date, qty: -q, unit_cost: 0, reason: 'SCRAP', note: why });
      return true;
    }),

    'stock.scrapList': () => db.prepare(`SELECT s.*, p.part_no, p.name, p.uom, ROUND(s.qty*s.unit_cost,2) AS value
      FROM scrap s JOIN parts p ON p.id=s.part_id ORDER BY s.scrap_date DESC, s.id DESC`).all(),

    // Undo a scrap entry made by mistake.
    'stock.unscrap': ({ id }) => tx(db, () => {
      const row = db.prepare("SELECT * FROM scrap WHERE id=? AND status='active'").get(id) || fail('This entry was already restored');
      db.prepare("UPDATE scrap SET status='restored' WHERE id=?").run(id);
      addMove(db, { part_id: row.part_id, move_date: row.scrap_date, qty: row.qty, unit_cost: 0, reason: 'SCRAP RESTORED', note: row.reason });
      return true;
    }),

    'stock.list': () => db.prepare(`SELECT p.id, p.part_no, p.name, p.uom, p.category, p.safety_stock, p.purchase_rate,
        COALESCE((SELECT SUM(qty) FROM stock_moves WHERE part_id=p.id),0) AS on_hand, ${AVG_COST} AS avg_cost,
        COALESCE((SELECT -SUM(qty) FROM stock_moves WHERE part_id=p.id AND doc_id IN (SELECT id FROM documents WHERE returnable=1)),0) AS out_qty
      FROM parts p WHERE p.track_stock=1 ORDER BY p.part_no`).all()
      .map((r) => {
        const q = qty(r.on_hand);
        const cost = money(r.avg_cost > 0 ? r.avg_cost : r.purchase_rate);
        // Goods out on returnable challans still belong to the company, so they keep their value.
        return { ...r, on_hand: q, out_qty: qty(r.out_qty), avg_cost: cost, value: money((q + r.out_qty) * cost), low: r.safety_stock > 0 && q <= r.safety_stock };
      }),

    'stock.moves': ({ part_id }) => {
      let balance = 0;
      return db.prepare(`SELECT m.*, d.doc_no, d.doc_type FROM stock_moves m LEFT JOIN documents d ON d.id=m.doc_id
        WHERE m.part_id=? ORDER BY m.id`).all(part_id)
        .map((m) => { balance = qty(balance + m.qty); return { ...m, balance }; })
        .reverse();
    },

    // Opening stock and physical-count corrections: enter the quantity actually counted.
    'stock.adjust': ({ part_id, counted, unit_cost, move_date, note }) => tx(db, () => {
      const part = db.prepare('SELECT * FROM parts WHERE id=?').get(part_id) || fail('Choose an item');
      if (!part.track_stock) fail('This item does not keep stock');
      date(move_date, 'Date');
      if (counted === '' || counted === null || counted === undefined) fail('Enter the counted quantity');
      const diff = qty(num(counted, 'Quantity') - onHand(db, part.id));
      if (diff === 0) fail('The counted quantity equals the current stock');
      const reason = text(note) || fail('Enter a reason (for example: opening stock)');
      addMove(db, {
        part_id: part.id, move_date, qty: diff, reason: 'ADJUST', note: reason,
        unit_cost: diff > 0 ? num(unit_cost, 'Unit cost') || part.purchase_rate : 0,
      });
      return true;
    }),
  };
}

module.exports = services;
Object.assign(module.exports, { onHand, addMove, avgCost });
