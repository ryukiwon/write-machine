import { readFileSync } from 'node:fs';
import { classify, loadArtists } from './artists.js';
import { getSettings, saveSettings, transaction } from './db.js';
import { changesOf, showFacts } from './facts.js';
import { CATEGORIES } from './genres.js';
import { RemoteError, wait } from './http.js';
import * as kopisApi from './sources/kopis.js';
import { SITES } from './sources/sites.js';
import { addDays, daysBetween, hoursSince, kst, stamp } from './time.js';
import { standsAlone } from './topics.js';

const HORIZON_DAYS = 150;
const DETAIL_LIMIT = 200;
const GIVE_UP_AFTER = 3;
const SITE_EVERY_HOURS = 10; // 예매처와 공연장의 공지는 하루 두 번쯤이면 충분하다.
const KEEP_CHANGE_DAYS = 60;
const KEEP_NOTICE_DAYS = 35; // 이미 열린 티켓도 적어 두어야 같은 공지를 다시 열어 보지 않는다.
const TOP_COUNT = 10;

const iso = (now) => now.toISOString();

function rememberStatus(db, part) {
  saveSettings(db, { collect: { ...getSettings(db).collect, ...part } });
}

/**
 * 키가 아직 없을 때 화면과 글 모양을 미리 볼 수 있는 예시 공연. 실제 게시에는 쓰지 않는다.
 * 언제 열어도 앞으로 열리는 공연으로 보이게 날짜를 민다. 공연 시각이 요일마다 적혀 있어서 요일은 그대로 둔다.
 */
export function loadSamples(db, now = new Date()) {
  const { checkedAt, shows } = JSON.parse(readFileSync(new URL('./data/sample-shows.json', import.meta.url), 'utf8'));
  const passed = Math.max(0, daysBetween(checkedAt, kst(now).date));
  const later = (day) => addDays(day, Math.ceil(passed / 7) * 7);
  const artists = loadArtists(db);
  const add = db.prepare(`INSERT OR REPLACE INTO shows
    (id, title, start_date, end_date, venue, area, times, booking, artist, category, sample, listed_at, checked_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?)`);
  transaction(db, () => {
    for (const s of shows) {
      const found = classify(s, artists);
      add.run(s.id, s.title, later(s.start), later(s.end), kopisApi.venueName(s.venue), s.area, s.times,
        JSON.stringify(s.booking), found?.name ?? null, found?.category ?? null, iso(now), iso(now));
    }
  });
  return shows.length;
}

/** 전에 자세히 본 공연(old)의 날짜, 시각, 장소가 바뀌었으면 적어 둔다. */
function noteChanges(db, old, show, now) {
  if (!old || old.organizer === null) return;
  const add = db.prepare('INSERT INTO changes (show, title, artist, category, fact, old_value, new_value, at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)');
  for (const { fact, from, to } of changesOf(showFacts(old), showFacts({ ...old, ...show }))) {
    add.run(old.id, show.title ?? old.title, old.artist, old.category, fact, from, to, iso(now));
  }
}

export function saveDetail(db, show, now) {
  const old = db.prepare('SELECT * FROM shows WHERE id = ?').get(show.id);
  noteChanges(db, old, { title: show.title, start_date: show.start, end_date: show.end, venue: show.venue, times: show.times }, now);
  db.prepare(`UPDATE shows SET title = ?, start_date = ?, end_date = ?, venue = ?, area = ?, times = ?, booking = ?,
    visit = ?, festival = ?, players = ?, organizer = ?, registered = COALESCE(?, registered), checked_at = ? WHERE id = ?`)
    .run(show.title, show.start, show.end, show.venue, show.area, show.times, JSON.stringify(show.booking),
      Number(Boolean(show.visit)), Number(Boolean(show.festival)), show.cast ?? '', show.organizer ?? '', show.registered ?? null, iso(now), show.id);
}

/** 글로 알렸고 아직 시작하지 않은 공연. 목록에서 빠져도 KOPIS에 하나씩 물어보기 전에는 지우지 않는다. */
const toldShows = (db, now) => new Set(db.prepare(`SELECT DISTINCT json_extract(told.value, '$.id') id
  FROM posts, json_each(posts.facts) told WHERE json_extract(told.value, '$.until') > ?`).all(stamp(now)).map(({ id }) => id));

/** 자세한 정보를 새로 받을 때인지. 모르는 공연은 한 번만 받아서 내한, 축제 표시로 장르를 가린다. */
function needsDetail({ artist, organizer, start_date: start, checked_at: checked }, today, now) {
  if (!artist) return !checked;
  if (organizer === null) return true;
  const left = daysBetween(today, start);
  return hoursSince(checked, now) > (left <= 7 ? 12 : left <= 30 ? 72 : 168);
}

/** 한 분야의 앞으로 다섯 달 일정과 예매 순위. 뮤지컬, 연극, 클래식은 어린이 공연과 이미 시작한 공연을 뺀다. */
async function listField({ key, field, today, api }) {
  // 해외 공연은 지역이 비어 있다. 취소돼도 늦게 고쳐지고, 상품이 닿기도 어려워서 뺀다.
  const rows = (await api.listShows(key, field, today, HORIZON_DAYS)).filter((r) => !r.openRun && r.end >= today && r.area);
  // 다섯 달 동안 공연이 하나도 없을 수는 없다. 이때 그대로 믿으면 모아 둔 일정이 모두 지워진다.
  if (!rows.length) throw new RemoteError('KOPIS가 빈 목록을 보냈어요. 잠시 뒤 다시 받아 주세요.', { retry: true });
  const top = await api.listRanks(key, field, today);
  const ranks = new Map(top.map((r) => [r.id, r.rank]));
  const ranked = rows.map((r) => ({ ...r, rank: ranks.get(r.id) }));
  if (field === 'music') return { top, rows: ranked };
  const kids = new Set((await api.listShows(key, field, today, HORIZON_DAYS, { kids: true })).map((r) => r.id));
  return { top, rows: ranked.filter((r) => r.start >= today && !kids.has(r.id) && !/어린이/.test(r.venue)) };
}

async function collectKopis({ db, key, now, api }) {
  const { date: today } = kst(now);
  const artists = loadArtists(db);
  const old = new Map(db.prepare('SELECT * FROM shows').all().map((s) => [s.id, s]));
  const told = toldShows(db, now);
  const lost = []; // 이미 알렸는데 목록에서 빠진 공연
  const drop = db.prepare('DELETE FROM shows WHERE id = ?');
  // 날짜가 바뀌었으면 시각과 장소도 바뀌었을 수 있어서 자세한 정보를 다시 받는다.
  const put = db.prepare(`INSERT INTO shows (id, title, start_date, end_date, venue, area, artist, category, field, rank, ranked, sample, listed_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?)
    ON CONFLICT(id) DO UPDATE SET title = excluded.title, start_date = excluded.start_date, end_date = excluded.end_date,
      artist = excluded.artist, category = excluded.category, field = excluded.field, rank = excluded.rank,
      ranked = MAX(shows.ranked, excluded.ranked), sample = 0, listed_at = excluded.listed_at,
      checked_at = CASE WHEN shows.start_date = excluded.start_date AND shows.end_date = excluded.end_date THEN shows.checked_at END`);
  const missed = [];
  for (const field of Object.keys(kopisApi.FIELDS)) {
    let rows;
    try {
      const listed = await listField({ key, field, today, api });
      rows = listed.rows;
      saveSettings(db, { ranks: { ...getSettings(db).ranks, [field]: { from: addDays(today, -7), to: addDays(today, -1), rows: listed.top.slice(0, TOP_COUNT) } } });
    } catch (error) {
      // 콘서트가 아닌 분야가 안 받아지면 그 분야만 전에 받은 일정을 그대로 두고 계속한다. KOPIS가 요청을 막고 있으면 더 묻지 않는다.
      if (field === 'music' || error.name !== 'RemoteError' || error.code === 'blocked') throw error;
      missed.push(CATEGORIES[field]);
      continue;
    }
    transaction(db, () => {
      for (const r of rows) {
        const { visit, festival } = old.get(r.id) ?? {};
        const found = classify({ ...r, visit, festival, field }, artists);
        if (!found && field !== 'music') continue; // 영상 상영처럼 다루지 않는 것
        noteChanges(db, old.get(r.id), { title: r.title, start_date: r.start, end_date: r.end }, now);
        put.run(r.id, r.title, r.start, r.end, r.venue, r.area, found?.name ?? null, found?.category ?? null, field, r.rank ?? null, Number(Boolean(r.rank)), iso(now));
      }
      for (const { id } of db.prepare('SELECT id FROM shows WHERE field = ? AND listed_at <> ?').all(field, iso(now))) {
        if (told.has(id)) lost.push(id);
        else drop.run(id);
      }
    });
  }

  // 모음 글에만 싣는 공연은 목록에 있는 날짜와 장소면 된다.
  const known = new Set(artists.map((a) => a.name));
  const due = db.prepare('SELECT id, artist, organizer, field, ranked, start_date, checked_at FROM shows ORDER BY artist IS NULL, start_date').all()
    .filter((s) => lost.includes(s.id) || (standsAlone(s, known) && needsDetail(s, today, now)))
    .sort((a, b) => lost.includes(b.id) - lost.includes(a.id));
  let failed = 0;
  for (const { id, artist } of due.slice(0, DETAIL_LIMIT)) {
    try {
      const detail = await api.getShow(key, id);
      failed = 0;
      if (detail) saveDetail(db, detail, now);
      else drop.run(id);
      if (detail && !artist) mark(db, 'shows', id, classify(detail, artists));
    } catch (error) {
      // 하나가 안 받아진 것은 다음에 다시 받는다. 잇따라 안 되면 KOPIS에 문제가 있는 것이니 멈추고 알린다.
      failed += 1;
      if (error.name !== 'RemoteError' || error.code === 'blocked' || failed === GIVE_UP_AFTER) throw error;
    }
    await wait(api.pause ?? 200);
  }
  const { count, matched } = db.prepare('SELECT COUNT(*) count, COUNT(artist) matched FROM shows').get();
  return { count, matched, ...(missed.length && { note: `${missed.join(', ')} 일정은 이번에 받지 못해서 전에 받은 것을 써요.` }) };
}

/** 이미 열어 본 공지인지. 여는 시각이 목록에 없는 곳은 아직 안 열린 티켓만 바뀌었는지 다시 본다. */
function alreadyRead(old, row, clock) {
  if (!old || !old.title.startsWith(row.title.replace(/\.\.$/, ''))) return false;
  if (!row.openAt) return old.open_at < clock;
  return [old.open_at, old.presale_at].includes(row.openAt) && (row.presaleAt === undefined || row.presaleAt === old.presale_at);
}

/** 잠깐 안 받아진 것은 조금 뒤에 한 번 더 받아 본다. */
async function twice(work, pause) {
  try {
    return await work();
  } catch (error) {
    if (!error.retry) throw error;
    await wait(pause * 4);
    return work();
  }
}

/**
 * 티켓 오픈 공지 한 곳. 다루는 장르의 공연만 공지를 열어 공연 날짜와 장소까지 읽는다.
 * again은 지난번에 열리지 않은 공지의 id. 이번에도 안 열린 것은 결과에 담아서 다음 수집 때 다시 본다.
 */
async function collectSite({ db, now, site: { name, read, whole }, again = [] }) {
  const artists = loadArtists(db);
  const recent = addDays(kst(now).date, -3); // 선예매만 열리고 일반예매가 며칠 뒤인 공지도 있다.
  const pause = read.pause ?? 500;
  const rows = (await twice(() => read.listOpenings(), pause)).filter((row) => !row.openAt || row.openAt >= recent);
  const known = new Map(db.prepare('SELECT * FROM openings WHERE site = ? AND manual = 0').all(name).map((o) => [o.id, o]));
  const put = db.prepare(`INSERT INTO openings
    (id, site, title, open_at, presale_name, presale_at, show_when, venue, url, artist, category, field, manual, listed_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?)
    ON CONFLICT(id) DO UPDATE SET title = excluded.title, open_at = excluded.open_at,
      presale_name = excluded.presale_name, presale_at = excluded.presale_at,
      show_when = excluded.show_when, venue = excluded.venue, field = excluded.field,
      artist = excluded.artist, category = excluded.category, listed_at = excluded.listed_at`);
  const kept = (old) => ({ title: old.title, openAt: old.open_at, presaleName: old.presale_name, presaleAt: old.presale_at, showWhen: old.show_when, venue: old.venue });
  const shut = []; // 열리지 않은 공지
  let blank = 0; // 언제 열리는지 읽지 못한 공지
  let matched = 0;
  let failed = 0;
  for (const row of rows) {
    let found = classify(row, artists);
    let more = {};
    if (found) {
      matched += 1;
      const old = known.get(row.id);
      if (!again.includes(row.id) && alreadyRead(old, row, stamp(now))) {
        more = kept(old);
      } else {
        try {
          more = await twice(() => read.getOpening(row), pause);
          failed = 0;
          if (!row.openAt && !more.openAt) blank += 1;
        } catch (error) {
          failed += 1;
          if (error.name !== 'RemoteError' || failed === GIVE_UP_AFTER) throw error;
          shut.push(row.id);
          if (old) more = { ...kept(old), ...(row.openAt && { openAt: row.openAt, presaleName: row.presaleName, presaleAt: row.presaleAt }) };
        }
        await wait(pause);
      }
    }
    const opening = { ...row, ...more };
    if (!opening.openAt) continue; // 언제 열리는지 모르거나, 다루지 않는 공연이라 열어 보지 않은 공지
    // YES24 목록의 긴 제목은 '..'로 잘려 있어서, 자세히 본 공지는 온전한 제목을 쓴다.
    const title = /\.\.$/.test(row.title) && more.title ? more.title : row.title;
    if (title !== row.title) found = classify({ ...row, title }, artists) ?? found;
    put.run(row.id, name, title, opening.openAt, opening.presaleName ?? null, opening.presaleAt ?? null,
      opening.showWhen ?? null, opening.venue ?? null, row.url, found?.name ?? null, found?.category ?? null, row.field ?? 'music', iso(now));
  }
  if (whole) db.prepare('DELETE FROM openings WHERE manual = 0 AND site = ? AND listed_at <> ?').run(name, iso(now));
  const note = [
    shut.length && `공지 ${shut.length}건이 열리지 않아서 다음에 다시 봐요.`,
    blank && `공지 ${blank}건은 티켓이 언제 열리는지 읽지 못했어요.`,
  ].filter(Boolean).join(' ');
  return { count: rows.length, matched, ...(shut.length && { again: shut }), ...(note && { note }) };
}

/** 올리기 직전에 한 곳의 티켓 소식을 다시 읽는다. again은 꼭 다시 열어 볼 공지의 id */
export async function rereadNotices({ db, now, name, again, sites = SITES }) {
  const site = Object.values(sites).find((s) => s.name === name);
  if (site) await collectSite({ db, now, site, again });
}

/** 한 곳이 실패해도 다른 곳은 계속 수집한다. 결과는 대시보드에 그대로 보인다. */
export async function collect({ db, secrets, now = new Date(), kopis = kopisApi, sites = SITES }) {
  const settings = getSettings(db);
  const part = async (name, work) => {
    const before = settings.collect[name] ?? {};
    try {
      rememberStatus(db, { [name]: { ok: true, at: iso(now), ...(await work()) } });
    } catch (error) {
      rememberStatus(db, { [name]: { ...before, ok: false, error: error.message, failedAt: iso(now) } });
    }
  };

  if (secrets.kopisKey) {
    await part('kopis', () => collectKopis({ db, key: secrets.kopisKey, now, api: kopis }));
  } else if (!db.prepare('SELECT 1 FROM shows WHERE sample = 0 LIMIT 1').get()) {
    loadSamples(db, now);
  }

  for (const [key, site] of Object.entries(sites)) {
    const { at, again } = settings.collect[key] ?? {};
    if (settings.sitesOff.includes(key) || (!again && hoursSince(at, now) < SITE_EVERY_HOURS)) continue;
    await part(key, () => collectSite({ db, now, site, again }));
  }
  db.prepare('DELETE FROM openings WHERE open_at < ?').run(addDays(kst(now).date, -KEEP_NOTICE_DAYS));
  db.prepare('DELETE FROM changes WHERE at < ?').run(iso(new Date(now.getTime() - KEEP_CHANGE_DAYS * 24 * 3600000)));
  return getSettings(db).collect;
}

function mark(db, table, id, found) {
  db.prepare(`UPDATE ${table} SET artist = ?, category = ? WHERE id = ?`).run(found?.name ?? null, found?.category ?? null, id);
}

/** 아티스트 목록이나 장르 규칙이 바뀌면 이미 모아 둔 일정도 다시 분류한다. */
export function rematch(db) {
  const artists = loadArtists(db);
  transaction(db, () => {
    for (const table of ['shows', 'openings']) {
      for (const row of db.prepare(`SELECT * FROM ${table}`).all()) mark(db, table, row.id, classify(row, artists));
    }
  });
}
