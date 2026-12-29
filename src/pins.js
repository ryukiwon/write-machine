// 사람이 업로드 예정에서 미리 정한 것. 정해 둔 글(pins)은 계정의 한 시각에 하나씩이고, 없는 시각은 규칙대로 고른다.
// 올리지 않기로 한 글(hidden)은 되돌릴 때까지 어느 시각에도 고르지 않는다.
import { addDays, stamp } from './time.js';

const KEEP_DAYS = 8; // 못 올린 글은 지난 7일 것까지 이어서 올린다(schedule.js).

/** kind는 글감의 종류(topics.js)이거나, 직접 쓴 글 'text', 쉬는 시각 'rest'. facts는 문구를 고칠 때의 날짜와 장소 */
const read = (row) => ({ slot: row.slot, kind: row.kind, items: JSON.parse(row.items), headline: row.headline, text: row.text, facts: row.facts });

export const loadPins = (db, account) => db.prepare('SELECT * FROM pins WHERE account = ? ORDER BY slot').all(account).map(read);

export function getPin(db, account, slot) {
  const row = db.prepare('SELECT * FROM pins WHERE account = ? AND slot = ?').get(account, slot);
  return row ? read(row) : null;
}

export function setPin(db, account, slot, { kind, items = [], headline = '', text = null, facts = null }, now = new Date()) {
  db.prepare('INSERT OR REPLACE INTO pins (account, slot, kind, items, headline, text, facts, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
    .run(account, slot, kind, JSON.stringify(items), headline, text, facts, now.toISOString());
}

export function clearPin(db, account, slot) {
  db.prepare('DELETE FROM pins WHERE account = ? AND slot = ?').run(account, slot);
}

/** 다시 쓸 일이 없는 지난 시각의 것을 지운다. */
export function dropOldPins(db, now) {
  db.prepare('DELETE FROM pins WHERE slot < ?').run(addDays(stamp(now).slice(0, 10), -KEEP_DAYS));
}

/** 계정의 게시 시각이 바뀌면 정해 둔 글도 그날의 새 시각으로 옮긴다. 자리가 모자라면 뒤의 것은 버린다. */
export function shiftPins(db, account, before, after, from) {
  const moved = loadPins(db, account).filter((pin) => pin.slot > from && !after.includes(pin.slot.slice(11)));
  for (const pin of moved) {
    clearPin(db, account, pin.slot);
    const slot = `${pin.slot.slice(0, 10)} ${after[Math.min(before.indexOf(pin.slot.slice(11)), after.length - 1)]}`;
    if (slot > from && !getPin(db, account, slot)) setPin(db, account, slot, pin);
  }
}

export const loadHidden = (db) => db.prepare('SELECT * FROM hidden ORDER BY id DESC').all().map((row) => ({ ...row, items: JSON.parse(row.items) }));

export function hide(db, account, { headline, items }, now = new Date()) {
  db.prepare('INSERT INTO hidden (account, headline, items, created_at) VALUES (?, ?, ?, ?)').run(account, headline, JSON.stringify(items), now.toISOString());
}

export function unhide(db, id) {
  db.prepare('DELETE FROM hidden WHERE id = ?').run(id);
}
