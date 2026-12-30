// 글을 올리는 계정. 장르를 나눠 맡고, 올리는 시각과 X 연결과 기록이 계정마다 따로다. 처음 여덟 계정은 db.js가 만든다.
import { getSettings, transaction } from './db.js';
import { GENRES } from './genres.js';
import { shiftPins } from './pins.js';
import { stamp } from './time.js';

/** X는 한 사람이 운영하는 계정을 10개까지로 정해 두었다. */
export const MOST_ACCOUNTS = 10;

/**
 * mode: 'test'는 기록만, 'live'는 실제 게시. resting: 쉬는 계정.
 * via: 올리는 길. 'api'는 X 공식 API, 'local'은 이 PC에만 있는 길(platforms/connect.js). x: 그 길로 연결한 X 계정. threads: 연결한 Threads 계정. 둘 다 비어 있으면 실제로 올리지 않는다.
 * startedAt: 이보다 앞선 시각의 글은 뒤늦게 올리지 않는다.
 */
const read = (row) => ({
  id: row.id, name: row.name, categories: JSON.parse(row.categories), times: JSON.parse(row.times), mode: row.mode, resting: Boolean(row.resting),
  via: row.via, x: row.x ? JSON.parse(row.x) : null, threads: row.threads ? JSON.parse(row.threads) : null, startedAt: row.started_at,
});
const same = (value) => value;
const json = (value) => (value ? JSON.stringify(value) : null);
const COLUMNS = {
  name: ['name', same], categories: ['categories', JSON.stringify], times: ['times', JSON.stringify], mode: ['mode', same], resting: ['resting', Number],
  via: ['via', same], x: ['x', json], threads: ['threads', json], startedAt: ['started_at', same], removed: ['removed', Number],
};

export const loadAccounts = (db) => db.prepare('SELECT * FROM accounts WHERE removed = 0 ORDER BY id').all().map(read);

export function getAccount(db, id) {
  const row = db.prepare('SELECT * FROM accounts WHERE id = ? AND removed = 0').get(Number(id));
  return row ? read(row) : null;
}

/** 기록에 쓸 이름. 지운 계정의 글도 기록에는 남는다. */
export const accountNames = (db) => Object.fromEntries(db.prepare('SELECT id, name FROM accounts').all().map(({ id, name }) => [id, name]));

/** 바뀐 칸만 적는다. 대시보드와 자동 실행이 함께 써도 서로 적은 값을 지우지 않는다. */
export function saveAccount(db, id, patch) {
  const names = Object.keys(patch);
  if (!names.length) return;
  db.prepare(`UPDATE accounts SET ${names.map((name) => `${COLUMNS[name][0]} = ?`).join(', ')} WHERE id = ?`).run(...names.map((name) => COLUMNS[name][1](patch[name])), id);
}

/** 이 계정에 적용되는 규칙. 함께 쓰는 설정에 계정의 것을 더한다. */
export const rulesOf = (db, account) => ({ ...getSettings(db), ...account });

/** 자동 게시가 챙겨야 하는 시각들. 쉬는 계정은 뺀다. */
export const allTimes = (accounts) => [...new Set(accounts.filter((a) => !a.resting).flatMap((a) => a.times))].sort();

/** 한 장르는 한 계정만 맡는다. 여러 계정이 같은 소식을 올리면 X가 도배로 본다. */
function takeGenres(db, id, categories) {
  for (const other of loadAccounts(db)) {
    if (other.id === id || !other.categories.some((c) => categories.includes(c))) continue;
    saveAccount(db, other.id, { categories: other.categories.filter((c) => !categories.includes(c)) });
  }
}

/** id가 없으면 새 계정을 만든다. 시각을 바꾸면 그 전에 지나간 시각의 글은 올리지 않고, 정해 둔 글은 새 시각으로 옮긴다. */
export function putAccount(db, { id, name, categories, times }, now = new Date()) {
  return transaction(db, () => {
    const genres = Object.keys(GENRES).filter((c) => categories.includes(c));
    const at = [...new Set(times)].sort();
    const old = id ? getAccount(db, id) : null;
    if (!old) {
      const { lastInsertRowid } = db.prepare('INSERT INTO accounts (name, categories, times, started_at, created_at) VALUES (?, ?, ?, ?, ?)')
        .run(name, JSON.stringify(genres), JSON.stringify(at), stamp(now), now.toISOString());
      takeGenres(db, Number(lastInsertRowid), genres);
      return Number(lastInsertRowid);
    }
    const moved = old.times.join() !== at.join();
    saveAccount(db, old.id, { name, categories: genres, times: at, ...(moved && { startedAt: stamp(now) }) });
    if (moved) shiftPins(db, old.id, old.times, at, stamp(now));
    takeGenres(db, old.id, genres);
    return old.id;
  });
}

/** 기록에 이름이 남도록 표시만 한다. 정해 둔 글은 함께 지운다. */
export function removeAccount(db, id) {
  transaction(db, () => {
    saveAccount(db, id, { removed: true, categories: [], x: null, threads: null });
    db.prepare('DELETE FROM pins WHERE account = ?').run(id);
    db.prepare('DELETE FROM hidden WHERE account = ?').run(id);
  });
}
