// 취소되거나 미뤄진 공연을 스스로 알아낸다. 근거는 KOPIS(제목에 취소라고 적거나 목록에서 뺀 공연), 공연장과 제작사의 공지, 뉴스다.
// 날짜나 장소까지 맞는 공연만 취소된 것으로 본다. 어느 공연의 이야기인지 모르겠으면 사람에게 묻고(checks.js), 그동안 글에 쓰지 않는다.
import { loadArtists } from './artists.js';
import { siteName } from './compose.js';
import { transaction } from './db.js';
import { datesIn, daysApart, samePlace } from './facts.js';
import { letters } from './text.js';
import { addDays, daysBetween, hoursSince, kst, stamp } from './time.js';
import { shortArea, shortVenue, tidyVenue } from './venues.js';

const LONG_DAYS = 7; // 이보다 오래 하는 공연은 하루 회차만 취소되기도 한다.
const AGAIN_HOURS = 1; // KOPIS에 잇따라 물은 것은 한 번으로 친다.

/* ---------- 제목 읽기 ---------- */

const LIVE = '콘서트|공연|투어|팬\\s?미팅|팬\\s?콘|쇼\\s?케이스|페스티벌|페스타|리사이틀|독주회|연주회|음악회|내한';
const SHOWS = new RegExp(`${LIVE}|뮤지컬|연극|오페라`);
/** 앞에 이런 말이 있으면 공연이 아니라 다른 것이 취소된 이야기다. */
const OTHER_THING = '(?:예약|예매|시사회|출연|숙박|구매|주문|계약|처분|면허|촬영|녹화|항공편|사인회)(?:을|를|도|까지)?\\s*(?:전격|돌연|줄줄이|무더기)?\\s*';
/** 뒤에 이런 말이 오면 취소를 바라거나, 아직 정하지 않았거나, 표를 취소하는 이야기다. */
const NOT_DONE = '\\s*(?:를|을|는|은|도)?\\s*(?:촉구|요구|요청|압박|압력|청원|호소|해\\s?달|해야|하라|하길|할까|할\\s?수|할\\s?뻔|될\\s?뻔|되나|위기|가능성|검토|고려|고심|논의|설(?![가-힣])|없|안\\s?(?:해|한|돼|된|하)|아니|아냐|철회|번복|막|피했|피하|면하|면했|수수료|표(?![가-힣]|\\S)|분(?![가-힣])|마감|규정|방법|기한|불가|협박|시\\s|하면)';
const OFF = new RegExp(`(?<!${OTHER_THING})(?:취소|무산|전면\\s?중단)(?!${NOT_DONE})`);
/** '연기'는 배우의 연기일 때가 더 많다. 공연 바로 뒤에 오고, 미뤘다는 말로 이어질 때만 */
const LATER = new RegExp(`(?:${LIVE}|일정|개막|월로|년으로|이후로)[^,."“”‘’']{0,14}연기(?=\\s*(?:$|[.,)\\]"'”’·!?→]|돼|됐|된|되|한다|했|하기로|하게|키로|결정|발표|확정|안내|공지|이유|사유|소식|한\\s?(?:이유|까닭|배경)|끝에))`);
const TICKETS = /(?:오픈|예매|판매)\s?(?:일정|일시|일|시각|시간)?(?:이|을|를)?\s?(?:잠정\s?)?(?:취소|연기)/; // 공연이 아니라 티켓을 여는 때가 바뀌었다는 공지
/** KOPIS나 예매처가 공연 제목에 덧붙인 말. 연극 '생활연기'는 아니다. */
const MARKED = /(?<![가-힣])(?:(?:공연|일정|잠정)\s?)*취소(?=[\s)\]]|$)|(?<![가-힣])(?:(?:공연|일정|잠정)\s?)+연기(?=[\s)\]]|$)|[[(]\s*연기\s*[\])]/;
const WHOLE = /개막|조기\s?(?:종연|폐막|종료)|전\s?회차|전면|남은|잔여/;
const ABROAD = /[美中日英獨佛泰]|미국|북미|남미|유럽|영국|런던|프랑스|파리(?!나무)|독일|스페인|이탈리아|일본|도쿄|오사카|나고야|후쿠오카|요코하마|삿포로|중국|베이징|상하이|청두|광저우|마카오|홍콩|대만|타이베이|가오슝|태국|방콕|베트남|하노이|호찌민|싱가포르|말레이시아|쿠알라룸푸르|인도네시아|자카르타|필리핀|마닐라|미얀마|캄보디아|호주|시드니|캐나다|뉴욕|라스베이거스|멕시코|브라질|두바이|러시아|해외/;
const CITY = /서울|부산|대구|인천|광주|대전|울산|세종|제주|수원|고양(?!이)|일산|용인|성남|부천|안산|안양|화성|평택|의정부|파주|김포|하남|이천(?!만)|춘천|원주|강릉|청주|천안|아산|전주|군산|익산|목포|여수|순천|포항|경주|구미|안동|창원|김해|진주|양산|거제|통영/g;

/** 제목이 공연의 취소(off)나 연기(later)를 알리는지. 아니면 null */
export function callOf(title) {
  const text = title.normalize('NFKC');
  if (!SHOWS.test(text) || TICKETS.test(text)) return null;
  return LATER.test(text) ? 'later' : OFF.test(text) ? 'off' : null;
}

/** 공연 제목에 취소(off)나 연기(later)라고 적혀 있는지. 아니면 null */
export function markOf(title) {
  const mark = MARKED.exec(title.normalize('NFKC'))?.[0];
  return mark ? (/연기/.test(mark) ? 'later' : 'off') : null;
}

const citiesIn = (text) => text.match(CITY) ?? [];

/* ---------- 날짜 읽기 ---------- */

const two = (n) => String(n).padStart(2, '0');
const DAY = /(?<y>\d{4})\s*[.\-/]\s*(?<ym>\d{1,2})\s*[.\-/]\s*(?<yd>\d{1,2})(?!\d)|(?<sm>\d{1,2})\s*[./]\s*(?<sd>\d{1,2})\s*(?=\([월화수목금토일]\))|(?<month>\d{1,2})월|(?<next>다음\s?달|내달)|(?<past>지난)|(?<soon>오는|이달|이번\s?달)|(?<day>\d{1,2})(?:일(?!\s?(?:간|차|째|동안|만에))|(?=\s*[~∼–,·-]\s*\d{1,2}일))(?!\s*(?:\([^)]*\)\s*)?(?:로|으로)\s)/g;
const JOINT = /^(?:\s|[,·~∼–\-()월화수목금토일]|과|와|및|부터)*$/;

/**
 * 글에 적힌 날짜들. 해가 없으면 기사를 쓴 날(written)과 가까운 앞날로, 달도 없으면 그 뒤로 처음 오는 그 날로 본다.
 * '지난 17일'과, 미룬 새 날짜인 '3월 6일로'는 뺀다.
 */
export function daysIn(text, written) {
  const [year, today] = [Number(written.slice(0, 4)), Number(written.slice(8))];
  const near = (month, day) => {
    const date = `${year}-${two(month)}-${two(day)}`;
    return date < addDays(written, -30) ? `${year + 1}${date.slice(4)}` : date;
  };
  const found = [];
  let month = null;
  let past = false;
  let end = 0; // 앞 날짜가 끝난 자리
  for (const { index, 0: all, groups: g } of text.matchAll(DAY)) {
    if (g.y) found.push(`${g.y}-${two(g.ym)}-${two(g.yd)}`);
    else if (g.sm) found.push(near(g.sm, g.sd));
    else if (g.month) month = { of: Number(g.month) };
    else if (g.next) month = { of: (Number(written.slice(5, 7)) % 12) + 1 };
    else if (g.past) past = true;
    else if (g.soon) { past = false; month = null; }
    else {
      const day = Number(g.day);
      if (month?.used && !JOINT.test(text.slice(end, index))) month = null; // '1월 9일 공연을 28일 취소했다'의 28일은 1월이 아니다.
      if (!past) found.push(month ? near(month.of, day) : day >= today ? `${written.slice(0, 8)}${two(day)}` : `${addDays(`${written.slice(0, 8)}01`, 31).slice(0, 8)}${two(day)}`);
      if (month) month.used = true;
      past = false;
      end = index + all.length;
    }
  }
  return found;
}

/* ---------- 어느 공연의 이야기인지 ---------- */

const SENTENCE = /(?<=[다요함음임됨]\.["'”’]?)\s+/;
const CALLED = /취소|무산|연기(?:한다|했|됐|하기로|하게|된|돼|되|를)|미뤄|미루|열리지\s*않|열지\s*않/;
const PLANNED = /예정이었|예정이던|예정됐던|예정된|열릴|열려던|열기로|계획이었|앞두고|앞둔/;
const GOES_ON = /예정대로|변동\s*없이|정상(?:적으로)?\s*(?:진행|개최)(?:된다|한다|됩니다|합니다|돼|될|할)/;
const REFUND = /환불|예매처|수수료/;
/** 취소된 공연을 말하는 문장만. 환불 기간이나 그대로 열리는 공연의 날짜를 읽지 않는다. */
const isAbout = (line) => (PLANNED.test(line) || (CALLED.test(line) && !REFUND.test(line))) && !GOES_ON.test(line);

const venueIn = (text, venue) => Boolean(venue) && [tidyVenue, shortVenue].some((name) => letters(name(venue)).length >= 3 && letters(text).includes(letters(name(venue))));

/** 취소됐을 수 있는 공연과 티켓. first와 last는 공연 날짜이고, 모르면 비어 있다. */
function upcoming(db, now) {
  const { date: today } = kst(now);
  const year = Number(today.slice(0, 4));
  const shows = db.prepare('SELECT * FROM shows WHERE artist IS NOT NULL AND sample = 0 AND end_date >= ?').all(today)
    .map((s) => ({ ...s, first: s.start_date, last: s.end_date, days: daysOf(s) }));
  const openings = db.prepare('SELECT * FROM openings WHERE artist IS NOT NULL AND manual = 0 AND open_at > ?').all(stamp(now)).map((o) => {
    const [first, last] = [year, year + 1].map((y) => datesIn(o.show_when, y)).find((d) => d?.[1] >= today) ?? [];
    return { ...o, first, last, days: daysOf(o) };
  });
  return [...shows, ...openings];
}

/** 소식을 적을 때의 공연 날짜. 그 뒤로 날짜가 바뀌면 이미 지나간 소식이다. */
const daysOf = (row) => (row.start_date ? `${row.start_date}~${row.end_date}` : row.show_when ?? '');

/** 이 티켓이 그 공연의 것인지. 공연 날짜가 겹치거나, 날짜를 모르면 장소가 같으면 된다. */
const isTicketOf = (opening, show) => opening.artist === show.artist
  && (opening.show_when ? daysApart(opening.show_when, show) === 0 : Boolean(opening.venue) && samePlace(show.venue, opening.venue, { loose: true }));

/** 제목에 이 공연의 이름이 나오는지. 아는 가수는 다른 표기까지 보고, 모르는 이름은 세 글자부터 본다. */
function isNamed(text, { artist }, known) {
  const who = known.get(artist);
  if (who?.others.some((other) => other.find.test(text))) return false;
  if (who?.aliases.some((alias) => alias.find.test(text))) return true;
  return (who?.names ?? [artist]).map(letters).some((name) => name.length >= (who ? 4 : 3) && letters(text).includes(name));
}

/**
 * 같은 이름의 공연(rows) 가운데 이 소식이 말하는 것. sure는 날짜나 장소까지 맞는 것, ask는 사람이 봐야 하는 것
 * at이면 그 공연장이 직접 낸 공지라서 장소는 맞는다.
 */
export function judge(rows, { title, lines = [], written, at = false }) {
  const head = title.normalize('NFKC');
  const about = [head, ...lines.flatMap((line) => line.normalize('NFKC').split(SENTENCE)).filter(isAbout)];
  const days = new Set(about.flatMap((line) => daysIn(line, written)).filter((day) => day > written));
  const cities = citiesIn(head);
  const cityOf = (row) => citiesIn(`${row.title} ${row.venue ?? ''} ${shortArea(row.area ?? '')}`);
  const there = rows.filter((row) => cityOf(row).some((city) => cities.includes(city)));
  const among = (there.length ? there : rows).map((row) => ({
    row,
    long: Boolean(row.first) && daysBetween(row.first, row.last) >= LONG_DAYS,
    hits: [row.first, row.last].filter((day) => days.has(day)).length,
    here: at || about.some((line) => venueIn(line, row.venue)),
  }));
  const places = among.filter(({ here }) => here);
  const isSure = ({ long, hits, here }) => !long && (hits === 2 || (here && !days.size && places.length === 1));
  const pick = (list) => list.map(({ row }) => row);
  const sure = among.filter(isSure);
  const close = among.filter((one) => !isSure(one) && (one.hits || (one.here && !sure.length)));
  if (sure.length || close.length) return { sure: pick(sure), ask: pick(close) };
  // 다른 날짜나 다른 곳이 적혀 있으면 우리가 모르는 공연의 이야기다.
  const elsewhere = days.size || (cities.length && !there.length) || (ABROAD.test(head) && !/내한/.test(head));
  return { sure: [], ask: elsewhere ? [] : pick(among) };
}

/* ---------- 적어 두기 ---------- */

/** 공연 하나의 소식. 더 확실한 소식이 오면 바꾸고, 날짜가 바뀌었거나 사람이 그대로 열린다고 한 뒤에 온 소식은 새로 적는다. */
export function noteCancel(db, { id, days }, { how, sure, source, title = '', url = null, written = null }, now) {
  return db.prepare(`INSERT INTO cancels (item, how, sure, source, title, url, written, days, at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(item) DO UPDATE SET how = excluded.how, sure = excluded.sure, source = excluded.source, title = excluded.title,
      url = excluded.url, written = excluded.written, days = excluded.days, at = excluded.at
    WHERE excluded.sure > cancels.sure OR excluded.days <> cancels.days OR (excluded.sure = 1 AND excluded.url IS NOT cancels.url
      AND EXISTS (SELECT 1 FROM answers WHERE key = 'gone:' || cancels.item AND answer = 'on' AND created_at > cancels.at))`).run(id, how, Number(sure), source, title, url, written, days, now.toISOString()).changes;
}

/**
 * 뉴스나 공지(list)에서 취소와 연기를 알리는 것을 골라 공연마다 적어 둔다. 찾은 공연 수를 돌려준다.
 * list의 하나는 { title, url, written, source, lines?, venue? }이고, venue가 있으면 그 공연장의 공지다.
 * read는 우리가 다루는 공연일 때만 기사를 여는 함수, seen은 이미 본 것의 주소. 날짜가 바뀐 공연에 옛 공지를 다시 맞추지 않게 한다.
 * 소식이 나온 뒤에 KOPIS에 처음 오른 공연은 새로 잡힌 공연이라서 그 소식의 공연이 아니다.
 */
export async function takeNews(db, list, now, { read = async () => [], seen = new Set() } = {}) {
  const calls = list.map((news) => ({ ...news, how: callOf(news.title) })).filter(({ how, url }) => how && !seen.has(url));
  if (!calls.length) return 0;
  const known = new Map(loadArtists(db).map((a) => [a.name, a]));
  const rows = upcoming(db, now);
  let found = 0;
  for (const news of calls) {
    const text = news.title.normalize('NFKC');
    const named = rows.filter((row) => isNamed(text, row, known) && (!news.venue || samePlace(row.venue ?? '', news.venue, { loose: true }))
      && (!row.first || daysBetween(row.first, row.last) < LONG_DAYS || WHOLE.test(text)) && !(row.registered?.slice(0, 10) > news.written));
    // 공연이 있으면 그 공연의 티켓은 따로 따지지 않는다. sortCancels가 함께 멈춘다.
    const mine = named.filter((row) => row.start_date || !named.some((show) => show.start_date && isTicketOf(row, show)));
    if (!mine.length) continue;
    const lines = news.lines ?? await read(news).catch((error) => { if (error.name !== 'RemoteError') throw error; return null; });
    const { sure, ask } = judge(mine, { ...news, lines: lines ?? [], at: Boolean(news.venue) });
    if (lines) seen.add(news.url); // 열리지 않은 기사는 다음에 다시 본다.
    for (const row of sure) found += noteCancel(db, row, { ...news, sure: true }, now);
    for (const row of ask) found += noteCancel(db, row, { ...news, sure: false }, now);
  }
  return found;
}

/* ---------- KOPIS에서 사라진 공연 ---------- */

/** 글에 적은 공연(from)을 KOPIS가 다른 번호(to)로 다시 올렸다. 새 번호의 공연을 새 소식으로 또 알리지 않게 한다. */
function moveTold(db, from, to) {
  for (const { id, items, facts } of db.prepare('SELECT id, items, facts FROM posts WHERE facts LIKE ?').all(`%"${from}"%`)) {
    const told = JSON.parse(facts);
    const next = told.some((t) => t.id === to) ? told.filter((t) => t.id !== from) : told.map((t) => (t.id === from ? { ...t, id: to } : t));
    const both = JSON.parse(items).flatMap((item) => (item.endsWith(from) ? [item, item.replace(from, to)] : item));
    db.prepare('UPDATE posts SET items = ?, facts = ? WHERE id = ?').run(JSON.stringify([...new Set(both)]), JSON.stringify(next), id);
  }
}

/**
 * 글로 알린 공연(show)이 KOPIS에 없다고 할 때. 잘못 온 답일 수 있어서, 시간을 두고 두 번 없다고 해야 내려간 것으로 본다.
 * 이름, 날짜, 건물이 같은 공연이 다른 번호로 있으면 그 공연으로 잇는다.
 */
export const noteGone = (db, show, now) => transaction(db, () => {
  const twin = db.prepare('SELECT * FROM shows WHERE artist = ? AND id <> ? AND start_date = ? AND end_date = ?').all(show.artist, show.id, show.start_date, show.end_date)
    .find((other) => samePlace(other.venue, show.venue, { loose: true }));
  if (twin) {
    moveTold(db, show.id, twin.id);
    db.prepare('DELETE FROM shows WHERE id = ?').run(show.id);
    return;
  }
  const item = { id: show.id, days: daysOf(show) };
  const before = db.prepare('SELECT * FROM cancels WHERE item = ? AND days = ?').get(item.id, item.days);
  // 뉴스에서 취소된 것 같다고 한 공연이 KOPIS에서도 사라졌으면 그 소식이 맞다.
  if (before && before.how !== 'gone') noteCancel(db, item, { ...before, sure: true }, now);
  else noteCancel(db, item, { how: 'gone', sure: Boolean(before) && hoursSince(before.at, now) >= AGAIN_HOURS, source: 'KOPIS', title: show.title }, now);
});

/** KOPIS에 다시 나타난 공연 */
export const noteBack = (db, id) => { db.prepare("DELETE FROM cancels WHERE item = ? AND how = 'gone'").run(id); };

/* ---------- 쓰기 ---------- */

export const loadCancels = (db) => db.prepare('SELECT * FROM cancels ORDER BY at DESC').all();

/** 제목에 취소나 연기라고 적힌 공연과 티켓은 그것이 근거다. 적어 두지 않고 볼 때마다 따져서, 제목을 고치면 저절로 풀린다. */
const byTitle = (row, how) => ({
  item: row.id, how, sure: 1, source: row.start_date ? 'KOPIS' : `${siteName(row.site)} 공지`, title: row.title, url: row.url ?? null, written: null, days: daysOf(row), at: '',
});

/**
 * 공연과 티켓마다 지금도 맞는 소식. { off: 취소나 연기로 보는 것, ask: 아직 확실하지 않은 것 }이고 둘 다 id로 찾는 Map이다.
 * 값에는 그 공연이나 티켓(row)이 함께 들어 있고, 공연을 따라 멈춘 티켓에는 그 공연의 id(show)도 있다.
 * 사람의 대답이 먼저다. 그대로 열린다고 한 뒤에 확실한 소식이 새로 오면, 스스로 정하지 않고 다시 묻는다(again).
 */
export function sortCancels({ shows, openings, cancels, answers }) {
  const noted = new Map(cancels.map((c) => [c.item, c]));
  const said = new Map(answers.map((a) => [a.key, a]));
  const [off, ask] = [new Map(), new Map()];
  for (const row of [...shows, ...openings.filter((o) => !o.manual)]) {
    const days = daysOf(row);
    const old = noted.get(row.id);
    const note = old && (!old.days || !days || old.days === days) ? old : null; // 날짜가 달라졌으면 지난 소식이다.
    const mark = markOf(row.title);
    const found = mark && !note?.sure ? byTitle(row, mark) : note;
    if (!found) continue;
    const answer = said.get(`gone:${row.id}`);
    const heard = answer?.about.days === found.days ? answer.answer : null;
    const again = heard === 'on' && Boolean(found.sure) && found.at > answer.at;
    if (heard === 'on' && !again) continue;
    (heard === 'off' || (found.sure && !heard) ? off : ask).set(row.id, { ...found, row, again });
  }
  // 취소된 공연의 티켓 소식도 함께 멈춘다. KOPIS에서 내려갔을 뿐이면 티켓은 예매처의 말을 따른다.
  const follow = (found, skip) => {
    for (const { row: show, ...cancel } of [...found.values()].filter(({ row, how }) => row.start_date && how !== 'gone')) {
      for (const row of openings.filter((o) => !skip.has(o.id) && isTicketOf(o, show))) {
        ask.delete(row.id);
        found.set(row.id, { ...cancel, item: row.id, row, show: show.id });
      }
    }
  };
  follow(off, new Set());
  follow(ask, off);
  return { off, ask };
}
