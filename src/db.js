import { DatabaseSync } from 'node:sqlite';
import { mkdirSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { stamp } from './time.js';

/** 데이터와 키가 저장소나 OneDrive에 올라가지 않도록 프로젝트 폴더가 아니라 사용자 폴더에 둔다. */
export const DATA_DIR = process.env.WRITE_MACHINE_DATA || join(homedir(), '.write_machine');

const SCHEMA = `
CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);

CREATE TABLE IF NOT EXISTS artists (
  name TEXT PRIMARY KEY, category TEXT NOT NULL, aliases TEXT NOT NULL DEFAULT '[]'
);

-- KOPIS의 최신 목록을 그대로 비춘다. 목록에서 사라진 공연은 여기서도 지운다.
CREATE TABLE IF NOT EXISTS shows (
  id TEXT PRIMARY KEY, title TEXT NOT NULL,
  start_date TEXT NOT NULL, end_date TEXT NOT NULL,
  venue TEXT NOT NULL DEFAULT '', area TEXT NOT NULL DEFAULT '',
  times TEXT NOT NULL DEFAULT '', booking TEXT NOT NULL DEFAULT '[]',
  artist TEXT, category TEXT,
  sample INTEGER NOT NULL DEFAULT 0,
  listed_at TEXT NOT NULL, checked_at TEXT,
  visit INTEGER NOT NULL DEFAULT 0, festival INTEGER NOT NULL DEFAULT 0,
  field TEXT NOT NULL DEFAULT 'music',
  rank INTEGER, ranked INTEGER NOT NULL DEFAULT 0, -- 지금 순위, 순위에 한 번이라도 들었는지
  registered TEXT, -- KOPIS에 처음 오른 때
  players TEXT NOT NULL DEFAULT '', organizer TEXT -- 출연진, 그리고 주최·주관·기획사. organizer가 NULL이면 아직 자세히 보지 않은 공연이다.
);

CREATE TABLE IF NOT EXISTS openings (
  id TEXT PRIMARY KEY, site TEXT NOT NULL, title TEXT NOT NULL,
  open_at TEXT NOT NULL, presale_name TEXT, presale_at TEXT,
  show_when TEXT, venue TEXT, url TEXT,
  artist TEXT, category TEXT,
  manual INTEGER NOT NULL DEFAULT 0, listed_at TEXT NOT NULL,
  field TEXT NOT NULL DEFAULT 'music'
);

-- 글을 올리는 계정(accounts.js). 지운 계정도 기록에 이름이 남도록 표시만 한다.
CREATE TABLE IF NOT EXISTS accounts (
  id INTEGER PRIMARY KEY, name TEXT NOT NULL, categories TEXT NOT NULL, times TEXT NOT NULL,
  mode TEXT NOT NULL DEFAULT 'test', resting INTEGER NOT NULL DEFAULT 0,
  via TEXT NOT NULL DEFAULT 'api', x TEXT, threads TEXT, started_at TEXT, -- x와 threads는 연결한 계정
  created_at TEXT NOT NULL, removed INTEGER NOT NULL DEFAULT 0
);

-- 업로드 예정에서 사람이 미리 정한 글과, 올리지 않기로 한 글(pins.js)
CREATE TABLE IF NOT EXISTS pins (
  account INTEGER NOT NULL, slot TEXT NOT NULL, kind TEXT NOT NULL,
  items TEXT NOT NULL DEFAULT '[]', headline TEXT NOT NULL DEFAULT '',
  text TEXT, facts TEXT, created_at TEXT NOT NULL,
  PRIMARY KEY (account, slot)
);
CREATE TABLE IF NOT EXISTS hidden (
  id INTEGER PRIMARY KEY, account INTEGER NOT NULL, headline TEXT NOT NULL,
  items TEXT NOT NULL, created_at TEXT NOT NULL
);

-- account가 비어 있으면 모든 계정이 함께 쓰는 링크다.
CREATE TABLE IF NOT EXISTS links (
  id INTEGER PRIMARY KEY, name TEXT NOT NULL, url TEXT NOT NULL UNIQUE,
  platform TEXT NOT NULL, artist TEXT, account INTEGER, source TEXT NOT NULL DEFAULT 'manual',
  created_at TEXT NOT NULL, last_used_at TEXT, use_count INTEGER NOT NULL DEFAULT 0
);

-- 한 계정의 게시 시각(slot) 하나에 글은 하나만. 같은 시각에 두 번 실행돼도 글이 겹치지 않는다.
CREATE TABLE IF NOT EXISTS posts (
  id INTEGER PRIMARY KEY, account INTEGER NOT NULL, slot TEXT NOT NULL, mode TEXT NOT NULL,
  status TEXT NOT NULL, kind TEXT, topic TEXT, headline TEXT, reason TEXT,
  category TEXT, artist TEXT, items TEXT NOT NULL DEFAULT '[]',
  main_text TEXT, reply_text TEXT, link_ids TEXT NOT NULL DEFAULT '[]',
  main_id TEXT, reply_id TEXT, send_key TEXT, error TEXT,
  steps TEXT NOT NULL DEFAULT '[]', cost REAL NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL, updated_at TEXT NOT NULL, posted_at TEXT,
  facts TEXT NOT NULL DEFAULT '[]', fixes TEXT NOT NULL DEFAULT '[]', -- 글에 적은 날짜와 장소, 바뀌었다고 알린 댓글(fixes.js)
  picture TEXT, alt TEXT, -- 함께 올린 그림의 파일 이름과 설명(card.js)
  written TEXT, -- 글을 쓴 날. ‘내일’이나 D-3 같은 말은 이날에만 맞다.
  threads TEXT, -- Threads에 올린 글과 댓글. main_id, reply_id, send_key는 X의 것이다.
  UNIQUE (account, slot)
);

-- 자세히 본 공연의 날짜, 시각, 장소가 바뀐 기록
CREATE TABLE IF NOT EXISTS changes (
  id INTEGER PRIMARY KEY, show TEXT NOT NULL, title TEXT NOT NULL, artist TEXT, category TEXT,
  fact TEXT NOT NULL, old_value TEXT NOT NULL, new_value TEXT NOT NULL, at TEXT NOT NULL
);

-- 공연이 취소되거나 미뤄졌다는 소식(cancel.js). 공연이나 티켓(item) 하나에 하나다. sure가 0이면 이 공연의 이야기인지 확실하지 않다.
CREATE TABLE IF NOT EXISTS cancels (
  item TEXT PRIMARY KEY, how TEXT NOT NULL, -- off(취소), later(연기), gone(KOPIS에서 사라짐)
  sure INTEGER NOT NULL, source TEXT NOT NULL, title TEXT NOT NULL DEFAULT '', url TEXT, written TEXT,
  days TEXT NOT NULL, at TEXT NOT NULL -- days는 소식을 적을 때의 공연 날짜. 달라졌으면 지난 소식이다.
);

-- 확인 필요 목록에 사람이 한 대답(checks.js). 같은 것을 다시 묻지 않으려고 적어 둔다.
CREATE TABLE IF NOT EXISTS answers (
  key TEXT PRIMARY KEY, answer TEXT NOT NULL, about TEXT NOT NULL, created_at TEXT NOT NULL
);
`;

/** 올라갔거나, 보내다 끊겨서 올라갔을 수도 있는 글을 고르는 조건. 보내는 중이라는 표시(send_key나 threads의 key)가 남은 글도 올린 글로 친다. */
export const SENT = '(main_id IS NOT NULL OR send_key IS NOT NULL OR threads IS NOT NULL)';
/** 그 가운데, 본문이 올라갔는지 아직 모르는 곳이 있는 글을 고르는 조건 */
export const UNSURE = "((main_id IS NULL AND send_key IS NOT NULL) OR (json_extract(threads, '$.main') IS NULL AND json_extract(threads, '$.key') IS NOT NULL))";

/** 모든 계정이 함께 쓰는 설정. 장르, 시각, 게시 방식, X 연결은 계정마다 따로다. */
const DEFAULTS = {
  extra: false, // 정해진 시각 말고도 새 소식이 있으면 더 올릴지
  makeUp: true, // PC나 인터넷 문제로 못 올린 글을 나중에 이어서 올릴지
  dailyMax: 5, // 한 계정이 하루에 올리는 글. 정해진 시각의 글까지 더한 수
  talk: true, // 가수 소개, 공연 이야기, 덕담을 글에 붙일지
  pictures: true, // 일정 그림을 그려서 글과 함께 올릴지
  sitesOff: [], // 티켓 오픈 공지를 받지 않기로 한 곳(sources/sites.js의 이름)
  collect: {},
  newsSeen: [], // 취소 소식을 찾느라 이미 열어 본 기사의 주소
  ranks: {}, // 분야별 지난주 예매 순위
  coupangCalls: [],
  coupangLinkCalls: [],
};

// 처음 만드는 계정. 소식이 많은 두 계정은 하루에 두 번 올려야 공연 전날까지 다 알린다.
const FIRST_ACCOUNTS = [
  ['아이돌', ['idol'], ['12:00']],
  ['J-POP·해외 내한', ['jpop', 'world'], ['12:00']],
  ['트로트', ['trot'], ['12:00']],
  ['서브컬처·페스티벌', ['festival', 'subculture'], ['12:00']],
  ['인디·밴드·힙합', ['hiphop', 'band'], ['12:00']],
  ['뮤지컬·연극', ['musical', 'play'], ['12:00']],
  ['발라드·추억의 가요', ['ballad', 'retro'], ['12:00', '18:00']],
  ['클래식·재즈', ['jazz', 'classic'], ['12:00', '18:00']],
];

/** 전에 만든 데이터에 없는 칸을 더한다. 있던 칸은 건드리지 않아서, 옛 코드로 켜 둔 대시보드도 그대로 쓸 수 있다. */
function addColumns(db) {
  const latest = new DatabaseSync(':memory:');
  latest.exec(SCHEMA);
  const columns = (from, table) => from.prepare(`PRAGMA table_info(${table})`).all();
  for (const { name: table } of latest.prepare("SELECT name FROM sqlite_schema WHERE type = 'table'").all()) {
    const have = new Set(columns(db, table).map((c) => c.name));
    for (const { name, type, notnull, dflt_value: value } of columns(latest, table)) {
      if (!have.has(name)) db.exec(`ALTER TABLE ${table} ADD COLUMN ${name} ${type}${notnull ? ' NOT NULL' : ''}${value === null ? '' : ` DEFAULT ${value}`}`);
    }
  }
  latest.close();
}

export function openDb(dir = DATA_DIR) {
  mkdirSync(dir, { recursive: true });
  const db = new DatabaseSync(join(dir, 'data.db'));
  db.exec('PRAGMA busy_timeout = 5000; PRAGMA journal_mode = WAL;');
  db.exec(SCHEMA);
  transaction(db, () => {
    addColumns(db);
    if (db.prepare('SELECT 1 FROM accounts').get()) return;
    const now = new Date();
    const add = db.prepare('INSERT INTO accounts (name, categories, times, started_at, created_at) VALUES (?, ?, ?, ?, ?)');
    for (const [name, categories, times] of FIRST_ACCOUNTS) add.run(name, JSON.stringify(categories), JSON.stringify(times), stamp(now), now.toISOString());
  });
  return db;
}

export function getSettings(db) {
  const saved = db.prepare('SELECT key, value FROM settings').all();
  return { ...DEFAULTS, ...Object.fromEntries(saved.map((row) => [row.key, JSON.parse(row.value)])) };
}

export function saveSettings(db, patch) {
  const put = db.prepare('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value');
  for (const [key, value] of Object.entries(patch)) put.run(key, JSON.stringify(value));
}

export function transaction(db, work) {
  db.exec('BEGIN IMMEDIATE');
  try {
    const result = work();
    db.exec('COMMIT');
    return result;
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }
}
