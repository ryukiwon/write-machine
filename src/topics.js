// 무엇을 올릴지 고른다. 곧 열리는 티켓이 먼저고, 공연은 날짜가 가까운 이름부터 하나씩 알린다.
// 하나씩으로는 늦는 공연이 생기면 여럿을 한 글에 모으고, 새로 알릴 것이 없으면 곧 하는 공연을 한 번 더 알리거나 쉰다.
// 달이 바뀔 무렵에는 그 달의 내한 공연을 한 번 모아서 알린다.
import { readFileSync } from 'node:fs';
import { classify, loadArtists } from './artists.js';
import { loadCancels } from './cancel.js';
import { findDoubts, loadAnswers } from './checks.js';
import { WriteError, clip, composeMain, whatFits } from './compose.js';
import { SENT, getSettings } from './db.js';
import { datesIn } from './facts.js';
import { FROM_ABROAD, GENRES } from './genres.js';
import { loadHidden, loadPins } from './pins.js';
import { introOf } from './remarks.js';
import { letters, squeeze } from './text.js';
import { addDays, daysBetween, fromKst, kst, monthDay, shortDay, stamp, weekday } from './time.js';

const OPEN_LEAD_MINUTES = 20; // 이보다 빨리 열리는 티켓은 알려도 늦다.
const PER_OPEN = 4; // 글 하나에 묶는 티켓. 이만큼 쌓이면 다음 글까지 기다리지 않는다.
const PER_TOUR = 8;
const PER_LIST = 6;
const NEW_DAYS = 5; // KOPIS에 오른 지 이만큼 지난 공연은 새로 나온 일정이라고 하지 않는다.
const NEAR_DAYS = 8; // 이 안으로 다가온 공연은 한 번 더 알린다. 상품이 공연 전에 닿을 만한 때이기도 하다.
const REST_DAYS = 5; // 같은 이름을 다시 알릴 때까지 띄우는 날
const SMALL_DAYS = 14; // 작은 공연 모음에 싣는 앞날
const TIP_REST_DAYS = 60;
const SONG_REST_DAYS = 90; // 같은 가수의 노래를 다시 권할 때까지 띄우는 날
const SONGS = 3; // 노래 추천 글에 적는 곡
const MONTH_LEAD_DAYS = 7; // 그 달의 내한 공연 모음은 이만큼 앞서부터,
const MONTH_LATE_DAYS = 3; // 그 달이 시작하고 이만큼 지날 때까지만 올린다.
const MONTH_LEAST = 5; // 이보다 적으면 하나씩 알리는 것으로 충분하다.
const TOP_RANK = 10;
const BIG_VENUE = /올림픽공원|KSPO|고척|인스파이어|잠실|월드컵|종합운동장|체육관|킨텍스|벡스코|엑스코|코엑스|대전컨벤션센터|김대중컨벤션센터|컨벤시아|라이브 아레나|KBS아레나|세종대극장|평화의전당|오페라극장|오페라하우스|해오름극장|샤롯데씨어터|블루스퀘어|드림씨어터|디큐브|LG SIGNATURE/;
const RANKS = {
  music: { name: '콘서트', tag: '#콘서트' },
  musical: { name: '뮤지컬', tag: '#뮤지컬' },
  play: { name: '연극', tag: '#연극' },
  classic: { name: '클래식', tag: '#클래식' },
};
/** 장르의 예매 순위가 KOPIS의 어느 분야에 있는지 */
const fieldOf = (category) => (category in RANKS ? category : 'music');
const TIPS = JSON.parse(readFileSync(new URL('./data/tips.json', import.meta.url), 'utf8'));
const DATED = /오늘|내일|모레|D-\d|새해 복|한 해도 고생|크리스마스 보내/;

const monday = (ymd) => addDays(ymd, -((weekday(ymd) + 6) % 7));
const unique = (list) => [...new Set(list)];
const isBig = (show) => BIG_VENUE.test(show.venue);

/** 예매 순위가 높거나 공연장이 큰 공연 먼저, 같으면 날짜순 */
const place = (show) => Math.min(show.rank ?? 99, isBig(show) ? TOP_RANK : 99);
const byImportance = (shows) => [...shows].sort((a, b) => place(a) - place(b) || a.start_date.localeCompare(b.start_date));
const byStart = (shows) => [...shows].sort((a, b) => a.start_date.localeCompare(b.start_date));

/** 한 이름이 여러 도시에서 공연해도 한 번씩만 */
const oneEach = (shows) => [...Map.groupBy(shows, (s) => s.artist).values()].map(([first]) => first);

/**
 * 공연 하나만으로 글을 쓸 만한지. 뮤지컬, 연극, 클래식은 작은 공연이 아주 많아서
 * 예매 순위에 한 번이라도 들었거나 아는 이름인 것만 따로 알리고, 나머지는 새 소식이 없는 날의 모음 글에만 싣는다.
 */
export const standsAlone = ({ field, ranked, artist }, known) => field === 'music' || Boolean(ranked) || known.has(artist);

/* ---------- 자료 ---------- */

/** 순위에 적을 이름. 아는 이름이 없으면 제목에서 지역만 뗀다. */
function rankName(row, field, artists) {
  return classify({ title: row.title, field }, artists)?.name ?? squeeze(row.title.replace(/\[[^\]]*\]/g, ''));
}

/**
 * 글을 고르는 데 쓰는 자료를 계정마다 모은다. accounts는 계정마다의 규칙(accounts.js의 rulesOf)이고, 그 순서대로 돌려준다.
 * 취소됐거나, 의심스러워서 사람의 확인을 기다리는 공연과 티켓(checks.js)은 뺀다.
 * 관람 준비 글(tips)은 여러 계정이 같은 글을 올리지 않도록 함께 센다.
 */
export function readTopicData(db, accounts) {
  const artists = loadArtists(db);
  const known = new Map(artists.map((a) => [a.name, a]));
  const all = {
    shows: db.prepare('SELECT * FROM shows WHERE artist IS NOT NULL ORDER BY start_date, title').all().map((row) => ({ ...row, booking: JSON.parse(row.booking) })),
    openings: db.prepare('SELECT * FROM openings WHERE artist IS NOT NULL ORDER BY open_at').all(),
  };
  const { stopped } = findDoubts({ ...all, known, answers: loadAnswers(db), cancels: loadCancels(db) });
  const [shows, openings] = [all.shows, all.openings].map((rows) => rows.filter(({ id }) => !stopped.has(id)));
  const posts = db.prepare(`SELECT account, mode, kind, artist, category, items, COALESCE(posted_at, created_at) sent_at FROM posts
    WHERE topic IS NOT NULL AND ${SENT} ORDER BY sent_at`).all()
    .map((row) => { const at = stamp(new Date(row.sent_at)); return { ...row, items: JSON.parse(row.items), at, date: at.slice(0, 10) }; });
  const tips = Object.fromEntries(['test', 'live'].map((mode) => [mode, new Map(posts.filter((p) => p.mode === mode && p.kind === 'tip').map((p) => [p.items[0], p.date]))]));
  const shared = {
    ranks: getSettings(db).ranks,
    known,
    hidden: new Set(loadHidden(db).flatMap((h) => h.items)),
    rankName: (row, field) => rankName(row, field, artists),
  };
  return accounts.map((rules) => ({
    ...shared,
    rules,
    tips: tips[rules.mode],
    pins: loadPins(db, rules.id),
    shows: shows.filter((s) => rules.categories.includes(s.category) && (rules.mode === 'test' || !s.sample)),
    openings: openings.filter((o) => rules.categories.includes(o.category)),
    history: posts.filter((p) => p.account === rules.id && p.mode === rules.mode),
  }));
}

/** 자료를 지금 시각에 맞춰 본다. isNew는 아직 알리지 않았고, 다른 시각에 올리기로 정해 두지도, 빼 두지도 않은 것 */
function lookAt(data, now) {
  const { rules: { times, extra, dailyMax }, shows, history, pins, hidden } = data;
  const { date: today } = kst(now);
  const at = stamp(now);
  const byId = new Map(shows.map((s) => [s.id, s]));
  const told = new Set();
  const named = new Map(); // 이름마다 마지막으로 알린 날
  for (const { items, artist, date } of history) {
    for (const item of items) told.add(item);
    for (const name of [artist, ...items.map((item) => byId.get(item)?.artist)]) if (name) named.set(name, date);
  }
  const kept = new Set([...hidden, ...pins.flatMap((pin) => pin.items)]);
  const perDay = extra ? Math.max(dailyMax, times.length) : times.length;
  const left = Math.max(1, perDay - history.filter((h) => h.date === today).length);
  const later = pins.filter((pin) => pin.slot > at).map((pin) => pin.slot);
  return {
    ...data, now, today, byId, told, named, kept, left,
    isNew: (item) => !told.has(item) && !kept.has(item),
    /** 지금 올리는 글부터 그날까지 규칙대로 고를 수 있는 글 수 */
    turns: (day) => left + perDay * daysBetween(today, day) - later.filter((slot) => slot.slice(0, 10) <= day).length,
    next: nextTurn(times, later, at),
  };
}

/** 다음에 규칙대로 고르는 시각. 쉬거나 다른 글을 정해 둔 시각은 건너뛴다. */
function nextTurn(times, taken, at) {
  for (let day = 0; ; day += 1) {
    const slot = times.map((time) => `${addDays(at.slice(0, 10), day)} ${time}`).find((s) => s > at && !taken.includes(s));
    if (slot) return slot;
  }
}

/* ---------- 티켓 ---------- */

/** '프랑스 국립 오케스트라'와 '프랑스 국립 오케스트라 내한'처럼 한쪽이 다른 쪽에 들어 있어도 같은 이름으로 본다. */
function sameName(a, b) {
  const [short, long] = [a, b].map(letters).sort((x, y) => x.length - y.length);
  return short === long || (short.length >= 3 && long.includes(short));
}

/** 공연 날짜가 겹치는지. 한쪽은 이번에 여는 회차만, 다른 쪽은 공연 기간 전체를 적기도 한다. 모르면 겹치는 것으로 본다. */
function sameDays(a, b) {
  const x = datesIn(a, 2001);
  return !x || !datesIn(b, 2001) || [2000, 2001, 2002].map((year) => datesIn(b, year)).some((y) => x[0] <= y[1] && y[0] <= x[1]);
}

/** 여러 곳에서 알린 같은 티켓을 하나로 묶는다. 두 번 알리지 않고, 살 수 있는 곳을 함께 적기 위해서다. */
export function mergeOpenings(openings) {
  const list = [];
  for (const o of openings) {
    const same = list.find((g) => g.open_at === o.open_at && !g.sites.includes(o.site) && sameName(g.artist, o.artist) && sameDays(g.show_when, o.show_when));
    if (!same) { list.push({ ...o, ids: [o.id], sites: [o.site] }); continue; }
    same.ids.push(o.id);
    same.sites.push(o.site);
    same.show_when ??= o.show_when;
    same.venue ??= o.venue;
    if (!same.presale_at) Object.assign(same, { presale_at: o.presale_at, presale_name: o.presale_name });
  }
  return list;
}

const soon = (now) => stamp(new Date(now.getTime() + OPEN_LEAD_MINUTES * 60000));
const dayWord = (today, day) => ['오늘', '내일'][daysBetween(today, day)] ?? shortDay(day);

/** 앞으로 열리는 티켓 가운데 wanted(열쇠)인 것. 선예매를 알릴 때 사흘 안의 일반예매도 함께 적는다. */
function openEvents({ now, today, openings }, wanted) {
  const events = [];
  for (const o of mergeOpenings(openings)) {
    const times = [
      { mark: ':pre', at: o.presale_at, label: o.presale_name || '선예매' },
      { mark: '', at: o.open_at, label: o.presale_at ? '일반예매' : '' },
    ].filter(({ mark, at }) => at && at >= soon(now) && wanted(o.ids.map((id) => `${id}${mark}`)));
    if (!times.length) continue;
    const [{ at }] = times;
    const shown = times.filter((t) => t.at.slice(0, 10) <= addDays(at.slice(0, 10), 3));
    events.push({
      id: o.id, keys: shown.flatMap(({ mark }) => o.ids.map((id) => `${id}${mark}`)), times: shown,
      sites: o.sites, title: o.title, showWhen: o.show_when, venue: o.venue, artist: o.artist, category: o.category, dayWord: dayWord(today, at.slice(0, 10)),
    });
  }
  return events.sort((a, b) => a.times[0].at.localeCompare(b.times[0].at));
}

/* ---------- 고르는 순서 ---------- */

const openChoice = (events) => ({ kind: 'open', items: events.flatMap((e) => e.keys) });
const showChoice = (kind, shows) => ({ kind, items: shows.map((s) => s.id) });

/** 아직 알리지 않은 공연을 이름마다 묶어서, 먼저 시작하는 이름부터 */
function waiting({ shows, known, isNew, today }) {
  return [...Map.groupBy(shows.filter((s) => s.start_date > today && isNew(s.id) && standsAlone(s, known)), (s) => s.artist).values()];
}

/** 전에 알린 공연. all이면 언제 하는 공연이든, 아니면 며칠 안으로 다가왔고 그 이름을 알린 지 한참 지난 것만 */
function reminders({ shows, known, told, kept, named, today }, all = false) {
  return byImportance(shows.filter((s) => {
    const left = daysBetween(today, s.start_date);
    return left >= 1 && told.has(s.id) && !kept.has(s.id) && !kept.has(`again:${s.id}`) && standsAlone(s, known)
      && (all || (left <= NEAR_DAYS && !told.has(`again:${s.id}`) && daysBetween(named.get(s.artist), today) >= REST_DAYS));
  })).map((s) => ({ kind: 'again', items: [`again:${s.id}`] }));
}

/** 그 달에 내한하는 이름마다 처음 여는 공연. more는 그 뒤로도 공연이 더 있는지 */
const visitors = ({ shows, today }, month) => [...Map.groupBy(
  shows.filter((s) => FROM_ABROAD.includes(s.category) && s.start_date.startsWith(month) && s.start_date > today), (s) => s.artist,
).values()].map(([first, ...others]) => ({ ...first, more: others.length > 0 }));

/** 달이 바뀔 무렵 한 번, 그 달의 내한 공연 모음. 여기에 실은 공연도 나중에 하나씩 따로 알린다. */
function monthChoices(about) {
  const month = addDays(about.today, MONTH_LEAD_DAYS).slice(0, 7);
  const item = `month:${month}`;
  if (daysBetween(`${month}-01`, about.today) > MONTH_LATE_DAYS || !about.isNew(item) || visitors(about, month).length < MONTH_LEAST) return [];
  return [{ kind: 'month', items: [item] }];
}

/** 따로 글을 쓰지 않는 작은 공연을 장르마다 모은다. 오래 쉰 장르부터 */
function smallLists({ rules: { categories }, shows, known, isNew, today, history }) {
  const lastAt = (category) => history.findLast((h) => h.kind === 'small' && h.category === category)?.at ?? '';
  return [...categories].sort((a, b) => lastAt(a).localeCompare(lastAt(b)))
    .map((category) => oneEach(byImportance(shows.filter((s) => s.category === category && !standsAlone(s, known) && isNew(s.id)
      && s.start_date > today && s.start_date <= addDays(today, SMALL_DAYS)))))
    .filter((found) => found.length >= 3)
    .map((found) => showChoice('small', found.slice(0, PER_LIST)));
}

function rankChoices({ rules: { categories }, isNew, today }) {
  return unique(categories.map(fieldOf)).map((field) => `rank:${field}:${monday(today)}`).filter(isNew).map((item) => ({ kind: 'rank', items: [item] }));
}

function tipChoices({ rules: { categories }, tips, kept, today }) {
  const month = Number(today.slice(5, 7));
  const suits = (tip) => (!tip.months || tip.months.includes(month)) && (!tip.genres || categories.some((c) => tip.genres.includes(c)));
  const last = (tip) => tips.get(`tip:${tip.id}`) ?? '2000-01-01';
  return TIPS.filter((tip) => suits(tip) && !kept.has(`tip:${tip.id}`) && daysBetween(last(tip), today) >= TIP_REST_DAYS)
    .sort((a, b) => last(a).localeCompare(last(b)))
    .map((tip) => ({ kind: 'tip', items: [`tip:${tip.id}`] }));
}

/** 늘 같은 차례로 섞는 열쇠. 가수 목록에서 나란히 있는 이름(같은 그룹의 멤버들)이 잇달아 나오지 않게 한다. */
const shuffled = (name) => [...name].reduce((sum, ch) => (sum * 31 + ch.codePointAt(0)) % 9973, 7);

/** 소개와 대표곡을 확인해 둔(data/intros.txt) 가수의 노래 추천. 곧 공연하는 이름부터 권한다. */
function songChoices({ rules: { categories }, shows, known, history, named, kept, today }) {
  const last = new Map(history.filter((h) => h.kind === 'songs').map((h) => [h.artist, h.date]));
  const since = (days, date) => !date || daysBetween(date, today) >= days;
  const next = new Map(shows.filter((s) => s.start_date > today).toReversed().map((s) => [s.artist, s.start_date]));
  return [...known.values()].filter(({ name, category }) => categories.includes(category) && introOf(name)?.songs.length > 1
      && !kept.has(`songs:${name}`) && since(SONG_REST_DAYS, last.get(name)) && since(REST_DAYS, named.get(name)))
    .map(({ name }) => ({ name, day: next.get(name) ?? '9999' }))
    .sort((a, b) => a.day.localeCompare(b.day) || shuffled(a.name) - shuffled(b.name))
    .map(({ name }) => ({ kind: 'songs', items: [`songs:${name}`] }));
}

/** 새 소식이 없는 날의 글. 공연을 다시 알리는 글과 작은 공연 모음을 번갈아 쓰고, 둘 다 없으면 예매 순위, 관람 준비, 노래 추천을 번갈아 쓴다. */
function* quietChoices(about) {
  const lastAt = ([{ kind }]) => about.history.findLast((h) => h.kind === kind)?.at ?? '';
  for (const kinds of [[reminders(about), smallLists(about)], [rankChoices(about), tipChoices(about), songChoices(about)]]) {
    yield* kinds.filter((list) => list.length).sort((a, b) => lastAt(a).localeCompare(lastAt(b))).flat();
  }
}

/** 글감을 좋은 것부터. extra면 정해진 시각 말고 더 올릴 만한 새 소식만 */
function* choices(about, extra) {
  const { today, now, left, next, turns, isNew } = about;
  const names = waiting(about);
  /** 앞으로의 자리 가운데 spare개를 다른 글에 내주면 공연 전날까지 알리지 못하는 이름이 생기는지 */
  const late = (spare) => names.some(([first], i) => turns(addDays(first.start_date, -1)) < i + 1 + spare);

  const tickets = openEvents(about, (keys) => keys.every(isNew)).filter((e) => e.times[0].at.slice(0, 10) <= addDays(today, 1));
  const urgent = tickets.length >= PER_OPEN || tickets.some((e) => e.times[0].at < soon(fromKst(next)));
  const open = extra && tickets.length <= left ? tickets.map((e) => openChoice([e])) : tickets.length ? [openChoice(tickets.slice(0, PER_OPEN))] : [];
  const openFirst = extra || urgent || !late(1);
  if (openFirst) yield* open;
  if (!extra && !late(1)) yield* monthChoices(about);
  if (!extra && names.length > 1 && late(1)) yield showChoice('list', names.map(([first]) => first).slice(0, PER_LIST));
  yield* names.map((shows) => showChoice('show', shows.slice(0, PER_TOUR)));
  if (!openFirst) yield* open;
  if (!extra) yield* quietChoices(about);
}

/* ---------- 글감 만들기 ---------- */

/** 모음 글에 적을 장르. 둘까지는 이름을 나란히 쓰고, 더 많으면 묶어서 부른다. */
function labelOf(categories) {
  const [first, second, third] = unique(categories);
  if (!second) return GENRES[first].list;
  return third ? '공연' : `${GENRES[first].name}·${GENRES[second].name} 공연`;
}
const tagsOf = (categories) => unique(categories.map((c) => GENRES[c].tag ?? '#콘서트일정')).slice(0, 2).join(' ');

function listTopic({ byId, today, rules }, items, reason) {
  const all = items.map((id) => byId.get(id)).filter((s) => s && s.start_date >= today);
  // 제목에 적는 날짜까지 맞도록, 다 들어갈 때까지 뒤의 것부터 뺀다. 남은 공연은 다음 글에서 알린다.
  for (let count = all.length; count > 1; count -= 1) {
    const shows = all.slice(0, count);
    const categories = rules.categories.filter((c) => shows.some((s) => s.category === c));
    const days = shows.map((s) => s.start_date).sort();
    const [from, to] = [days[0], days.at(-1)].map(monthDay);
    const stage = categories.every((c) => GENRES[c].stage);
    const name = stage ? `곧 개막하는 ${categories.map((c) => GENRES[c].name).join('·')}` : `다가오는 ${labelOf(categories)}`;
    const topic = { shows, headline: `${name} (${from === to ? from : `${from}–${to}`})`, tag: tagsOf(categories), category: categories.length === 1 ? categories[0] : null };
    if (whatFits({ kind: 'list', ...topic }).length < count) continue;
    return { ...topic, items: shows.map((s) => s.id), reason: reason(shows) };
  }
  return null;
}

/** 올리는 날에서 본 때. 예정을 미리 볼 때 헷갈리지 않도록 오늘, 내일이라고 하지 않는다. */
const ahead = (what, from, to) => {
  const left = daysBetween(from, to);
  return left === 0 ? `${what} 당일` : left === 1 ? `${what} 하루 전` : `${what} ${left}일 전`;
};

const MAKE = {
  open(about, items) {
    const found = openEvents(about, (keys) => keys.some((key) => items.includes(key))).slice(0, PER_OPEN);
    if (!found.length) return null;
    const events = whatFits({ kind: 'open', events: found });
    const [{ times, artist, category }] = events;
    return {
      items: events.flatMap((e) => e.keys), events, artist, category,
      headline: events.length === 1 ? `${artist} 티켓 오픈` : `티켓 오픈 ${events.length}건`, reason: ahead('티켓 오픈', about.today, times[0].at.slice(0, 10)),
    };
  },

  show({ byId, known, today }, items) {
    const all = items.map((id) => byId.get(id)).filter((s) => s && s.start_date >= today);
    if (!all.length) return null;
    const [{ artist, category, start_date: start }] = all;
    const fresh = daysBetween(today, start) > NEAR_DAYS && all.some((s) => s.registered >= addDays(today, -NEW_DAYS));
    const topic = { artist, category, fresh, headline: artist };
    const shows = all.length > 1 ? whatFits({ kind: 'show', ...topic, shows: all }, { artist: known.get(artist) }) : all;
    const [best] = byImportance(shows);
    const reasons = [fresh ? '새로 나온 공연' : ahead('공연', today, start), shows.length > 1 && `${shows.length}곳`, best.rank && `예매 ${best.rank}위`, isBig(best) && '큰 공연장'];
    return { ...topic, shows, rest: all.length - shows.length, items: shows.map((s) => s.id), reason: reasons.filter(Boolean).join(' · ') };
  },

  again({ byId, today }, [item]) {
    const show = byId.get(item.slice('again:'.length));
    if (!show || show.start_date < today) return null;
    return { items: [item], shows: [show], artist: show.artist, category: show.category, headline: show.artist, reason: `다시 알림 · ${ahead('공연', today, show.start_date)}` };
  },

  list: (about, items) => listTopic(about, items, (shows) => `날짜가 가까운 공연 ${shows.length}건 모음`),
  small: (about, items) => listTopic(about, items, (shows) => `작은 공연 ${shows.length}건 모음`),

  /** 다 못 실으면 예매 순위가 높거나 공연장이 큰 공연부터 싣고, 나머지는 수만 적는다. J-POP만 맡은 계정이면 제목에도 그렇게 적는다. */
  month(about, [item]) {
    const month = item.split(':')[1];
    const mine = about.rules.categories.filter((c) => FROM_ABROAD.includes(c));
    const name = mine.length === 1 ? GENRES[mine[0]].list : '내한 공연';
    const all = byImportance(visitors(about, month));
    const everyone = byStart(all); // 그림에는 글에 못 실은 팀까지 모두 적는다.
    for (let count = all.length; count > 1; count -= 1) {
      const shows = byStart(all.slice(0, count));
      const categories = unique(shows.map((s) => s.category));
      const topic = { shows, everyone, rest: all.length - count, headline: `${Number(month.slice(5))}월 ${name} ${all.length}팀`, tag: tagsOf(categories) };
      if (whatFits({ kind: 'month', ...topic }).length < count) continue;
      return { ...topic, items: [item], category: categories.length === 1 ? categories[0] : null, reason: '내한 공연 모음 · 하나씩 따로도 알려요' };
    }
    return null;
  },

  /** 콘서트는 순위에 든 공연 가운데 이 계정이 맡은 장르의 것만 싣는다. 나머지 분야는 이미 시작한 공연까지 싣는다. */
  rank({ rules, shows, ranks, rankName: nameOf, today }, [item]) {
    const field = item.split(':')[1];
    const found = ranks[field];
    if (!found || daysBetween(found.to, today) > 7) return null;
    const rows = field !== 'music' ? found.rows.filter((r) => r.end >= today).map((r) => ({ ...r, name: nameOf(r, field) }))
      : oneEach(shows.filter((s) => s.field === 'music' && s.rank && s.end_date >= today).sort((a, b) => a.rank - b.rank))
        .map((s) => ({ rank: s.rank, name: s.artist, start: s.start_date, end: s.end_date, area: s.area }));
    if (rows.length < 5) return null;
    const mine = rules.categories.filter((c) => fieldOf(c) === field);
    return {
      items: [item], ranks: rows, from: found.from, to: found.to, category: mine.length === 1 ? mine[0] : null, reason: '새 소식이 없는 날 · 예매 순위', tag: field === 'music' ? tagsOf(mine) : RANKS[field].tag,
      headline: field === 'music' ? `예매 순위에 든 ${labelOf(mine)}` : `최근 한 주 ${RANKS[field].name} 예매 순위`,
    };
  },

  tip(_, [item]) {
    const tip = TIPS.find(({ id }) => item === `tip:${id}`);
    return tip ? { items: [item], headline: tip.title, lines: tip.lines, tag: tip.tag, reason: '새 소식이 없는 날 · 관람 준비' } : null;
  },

  /** 앞으로 하는 공연이 있으면 가장 가까운 것을 함께 알린다. 그 날짜가 바뀌면 이 글에도 바로잡는 댓글이 달린다. */
  songs({ known, shows, today }, [item]) {
    const artist = known.get(item.slice('songs:'.length));
    const found = artist && introOf(artist.name);
    if (!found || found.songs.length < 2) return null;
    return {
      items: [item], shows: shows.filter((s) => s.artist === artist.name && s.start_date > today).slice(0, 1), artist: artist.name, category: artist.category,
      headline: `오늘은 ${artist.name} 노래 어때요?`, intro: found.text, songs: found.songs.slice(0, SONGS), reason: '새 소식이 없는 날 · 노래 추천',
    };
  },
};

/** kind와 items로 글감을 만든다. 그사이 끝났거나 사라졌거나, 글자 수에 맞게 쓸 수 없으면 null */
function make(about, { kind, items }) {
  try {
    const made = MAKE[kind](about, items);
    if (!made) return null;
    const topic = { kind, topic: `${kind}:${made.items.join('+')}`, artist: null, category: null, shows: [], ...made };
    // 제목은 글에 적히는 그대로 쓴다. '아이브'가 아니라 '아이브 콘서트'
    const { headline } = composeMain(topic, { artist: about.known.get(topic.artist), today: about.today, ads: true });
    return { ...topic, headline };
  } catch (error) {
    if (error instanceof WriteError) return null;
    throw error;
  }
}

/** 규칙대로 고른 글감. 알릴 것이 없으면 null */
export function pickTopic(data, now, { extra = false } = {}) {
  const about = lookAt(data, now);
  return choices(about, extra).map((choice) => make(about, choice)).find(Boolean) ?? null;
}

/** 사람이 바꿔 고를 수 있는 글감을 모두, 규칙이 고르는 순서대로. 며칠 뒤에 열리는 티켓과 이미 알린 공연까지 넣는다. */
export function listTopics(data, now) {
  const about = lookAt(data, now);
  const all = [...choices(about, false), ...openEvents(about, (keys) => keys.every(about.isNew)).map((e) => openChoice([e])), ...reminders(about, true)];
  return [...new Map(all.map((choice) => make(about, choice)).filter(Boolean).map((topic) => [topic.topic, topic])).values()];
}

/** 저장해 둔 종류와 열쇠로 글감을 다시 만든다. */
export const makeTopic = (data, choice, now) => make(lookAt(data, now), choice);

/** 문구를 고친 뒤에 날짜나 장소가 바뀌었는지 알아보는 표시 */
export const factsOf = ({ shows, events = [], ranks = [] }) => JSON.stringify([
  shows.map((s) => [s.id, s.start_date, s.end_date, s.times, s.venue]), events.map((e) => e.times.map((t) => t.at)), ranks.map((r) => [r.rank, r.name]),
]);

/** '오늘', 'D-3'처럼 올리는 날에 따라 틀릴 수 있는 말이 있는지 */
export const isDated = (text) => DATED.test(text);

/**
 * 이 시각에 올릴 글. 사람이 정해 둔 것이 있으면 그것을 쓰고, 없거나 그사이 쓸 수 없게 됐으면 규칙대로 고른다.
 * text: 사람이 고친 문구. by: 'me' | 'rule'. note: 정해 둔 대로 하지 못한 까닭. 쉬면 topic이 null이다.
 */
export function chooseTopic(data, slot, now, { extra = false } = {}) {
  const pin = data.pins.find((p) => p.slot === slot);
  if (pin?.kind === 'rest') return { topic: null, text: null, by: 'me', note: '' };
  const usable = pin?.text && !(isDated(pin.text) && slot.slice(0, 10) !== kst(now).date);
  if (pin?.kind === 'text' && usable) {
    const topic = { kind: 'text', topic: `text:${slot}`, headline: clip(pin.text.split('\n')[0], 60), reason: '직접 쓴 글', artist: null, category: null, items: [], shows: [] };
    return { topic, text: pin.text, by: 'me', note: '' };
  }
  const topic = pin && pin.kind !== 'text' ? makeTopic(data, pin, now) : null;
  if (!topic) return { topic: pickTopic(data, now, { extra }), text: null, by: 'rule', note: pin ? '정해 둔 글을 쓸 수 없게 돼서 다시 골랐어요.' : '' };
  const keep = usable && pin.facts === factsOf(topic);
  return { topic, text: keep ? pin.text : null, by: 'me', note: pin.text && !keep ? '담을 공연이나 날짜, 장소가 바뀌어서 고친 문구 대신 새로 썼어요.' : '' };
}
