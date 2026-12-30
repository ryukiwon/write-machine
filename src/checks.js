// 글로 쓰기 전에 의심스러운 공연과 티켓을 가려낸다. 사람이 대시보드의 '확인 필요'에서 맞다고 하기 전에는 글에 쓰지 않는다.
// 의심은 적어 두지 않고 볼 때마다 다시 따진다. 그래서 KOPIS나 예매처가 내용을 고치면 저절로 풀린다.
import { GUESTS, loadArtists } from './artists.js';
import { loadCancels, sortCancels } from './cancel.js';
import { need } from './errors.js';
import { daysApart, samePlace } from './facts.js';
import { FROM_ABROAD, GENRES } from './genres.js';
import { letters } from './text.js';
import { monthDay } from './time.js';

const AT_HOME = ['idol', 'hiphop', 'trot', 'ballad', 'band', 'retro'];
const NEAR_DAYS = 3; // 같은 이름, 같은 장소에서 이만큼 어긋난 날짜는 한쪽이 틀린 것으로 본다. 더 멀면 다른 공연이다.
const MORE_SHOWS = /추가|연장|앙코르|앵콜|encore/i;

/* ---------- 이름 ---------- */

const WORD = '[^\\s,:;[\\]()&×/|·"\'‘’“”<>]+';
const BEFORE = new RegExp(`(${WORD})\\s$`);
const AFTER = new RegExp(`^\\s(${WORD})`);
// 제목에서 이름 옆에 흔히 오는 말. 이런 말이 붙어 있으면 이름은 거기서 끝난 것이다.
const USUAL_AFTER = /^(?:전국|단독|콘서트|공연|투어|라이브|팬|클럽|소극장|연말|송년|신년|새해|크리스마스|봄|여름|가을|겨울|내한|데뷔|정규|기획|특별|스페셜|앙코르|앵콜|첫|두|세|네|솔로|아시아|월드|미니|조인트|어쿠스틱|쇼|밴드|트로트|발라드|재즈|리사이틀|독주회|시즌|생일|파티|음악회|in$|the$|one$|oneman|b-?day|birthday|party|concert|tour|live|world|asia|fan|solo|show|club|special|mini|joint|unplugged|acoustic|festival|vol|season|\d)/i;
const USUAL_BEFORE = /(?:가수|가객|보컬리스트|피아니스트|기타리스트|기념|콘서트|공연|투어|라이브|특집|전설|레전드|봄|여름|가을|겨울|회|with|feat\.?|live|presents|\d)$|^(?:of|the|by|in|at|and|for|from)$/i;
const EVENT = /콘서트|concert|투어|tour|공연|라이브|live|팬\s?미팅|팬\s?콘|쇼케이스/i;

const isKorean = (text) => /[가-힣]/.test(text);
/** 한글 두 글자, 영문 세 글자까지는 다른 이름의 일부일 때가 많다. */
const isShort = (name) => letters(name).length <= (isKorean(name) ? 2 : 3);

/** 제목에 아티스트 이름이 나온 자리들. 가장 길게 적힌 것부터 */
function spotsOf(title, { aliases }) {
  return aliases.map((alias) => alias.find.exec(title)).filter(Boolean)
    .map((hit) => ({ from: hit.index, to: hit.index + hit[0].length, text: hit[0] })).sort((a, b) => b.text.length - a.text.length);
}

/** 짧은 이름 옆에 붙어 있어서 함께 한 이름일 수 있는 말까지. '유리 킴 콘서트'에서 '유리 킴' */
function longerName(title, { from, to, text }) {
  const isPlace = (word) => title.includes(`[${word}`); // '부활 장성 콘서트 [장성]'
  const joins = (word, usual) => word && isKorean(word) === isKorean(text) && !/^x$/i.test(word) && !usual.test(word) && !isPlace(word);
  const before = BEFORE.exec(title.slice(0, from))?.[1];
  const after = AFTER.exec(title.slice(to))?.[1];
  if (joins(after, USUAL_AFTER)) return `${text} ${after}`;
  return joins(before, USUAL_BEFORE) ? `${before} ${text}` : null;
}

/** 이 공연이나 티켓이 정말 그 아티스트의 것인지 의심스러운 까닭. 없으면 null */
function nameTrouble({ title: raw, visit, players = '', organizer = null }, artist) {
  const title = raw.normalize('NFKC');
  const [spot, ...others] = spotsOf(title, artist);
  if (!spot) return null;
  const visiting = Boolean(visit) || /내한/.test(title);
  const isGuest = GUESTS.exec(title)?.index < spot.from;
  if (visiting && AT_HOME.includes(artist.category) && (isGuest || isShort(spot.text))) return '내한 공연이라고 적혀 있어서, 이름이 같은 해외 가수의 공연일 수 있어요.';
  if (!visiting && organizer !== null && FROM_ABROAD.includes(artist.category)) return '해외 가수로 알고 있는데 KOPIS에 내한 표시가 없어요.';

  const mine = artist.names.map(letters);
  const people = players.replace(/\s*등$/, '').split(/,\s*/).filter((name) => letters(name).length >= 2);
  // 출연진에 이름이 있거나, 제목에 한글과 영문 이름이 함께 있으면 맞다.
  if (people.some((name) => mine.includes(letters(name))) || others.some((o) => o.from >= spot.to || o.to <= spot.from)) return null;
  const longer = isShort(spot.text) && longerName(title, spot);
  if (longer) return `제목에 적힌 이름이 ‘${longer}’일 수 있어요.`;
  const lead = title.slice(0, title.indexOf(':') + 1);
  const host = spot.from >= lead.length && EVENT.test(lead) && people.find((name) => letters(lead).includes(letters(name)) && !mine.some((m) => m.includes(letters(name))));
  return host ? `제목 앞에 다른 출연자 ‘${host}’의 이름이 있어요.` : null;
}

/* ---------- 의심스러운 것 찾기 ---------- */

const firmsOf = ({ organizer }) => (organizer ? organizer.split(', ') : []);
const datesAndPlaces = (show, opening) => JSON.stringify([show.start_date, show.end_date, show.venue, opening.show_when, opening.venue]);

/** KOPIS와 티켓 소식이 같은 공연을 다르게 적었으면 그 KOPIS 공연. 한 곳이라도 맞는 공연이 있으면 null */
function clashOf(opening, shows) {
  if (!opening.venue || GENRES[opening.category].events || MORE_SHOWS.test(opening.title)) return null;
  const rows = shows.filter((s) => s.artist === opening.artist)
    .map((show) => ({ show, gap: daysApart(opening.show_when, show), here: samePlace(show.venue, opening.venue, { loose: true }) })).filter(({ gap }) => gap !== null);
  if (rows.some(({ gap, here }) => !gap && here)) return null;
  return rows.find(({ gap, here }) => (here ? gap <= NEAR_DAYS : !gap))?.show ?? null;
}

const GONE = { off: '취소', later: '연기' };
const cancelTrouble = ({ how, source, written, again }) => {
  const from = `${source}${written ? `(${monthDay(written)})` : ''}에`;
  return again ? `그대로 열린다고 대답한 뒤에 ${from} ${GONE[how]} 소식이 나왔어요.` : `${from} ${GONE[how]} 소식이 있는데, 이 공연의 이야기인지 확실하지 않아요.`;
};
/** 취소됐을 수 있는 공연이나 티켓 하나를 질문 모양으로 */
const askGone = (cancel) => ({ key: `gone:${cancel.item}`, kind: 'gone', cancel, [cancel.row.start_date ? 'show' : 'opening']: cancel.row });

/**
 * shows와 openings 가운데 의심스럽거나 취소된 것. known은 이름으로 찾는 아티스트 목록, answers는 loadAnswers가 읽은 대답
 * stopped: 글에 쓰지 않을 id들. questions: 아직 대답하지 않은 것 { key, kind: 'name' | 'clash' | 'gone', why, show, opening }
 * off, ask: 취소나 연기로 보는 것과 아직 확실하지 않은 것(cancel.js의 sortCancels)
 */
export function findDoubts({ shows, openings, known, answers, cancels = [] }) {
  const said = new Map(answers.map((a) => [a.key, a]));
  const trusted = answers.filter((a) => a.answer === 'yes').map((a) => a.about);
  const questions = [];
  const { off, ask } = sortCancels({ shows, openings, cancels, answers });
  const stopped = new Set([...off.keys(), ...ask.keys()]);
  // KOPIS에서 한 번 안 보인 공연은 다음에 받을 때 스스로 확인하고, 티켓은 그 공연에 대답하면 함께 정해진다.
  for (const cancel of ask.values()) if (cancel.how !== 'gone' && !cancel.show) questions.push({ ...askGone(cancel), why: cancelTrouble(cancel) });
  const isSure = ({ id, artist, ...row }) => trusted.some((t) => t.artist === artist && (t.id === id || t.firms.some((firm) => firmsOf(row).includes(firm))));

  const checkName = (row, side) => {
    const artist = known.get(row.artist);
    const why = artist && !GENRES[artist.category].events && nameTrouble(row, artist);
    if (!why || isSure(row)) return;
    const key = `name:${row.id}:${row.artist}`;
    stopped.add(row.id);
    if (!said.has(key)) questions.push({ key, kind: 'name', why, [side]: row });
  };
  for (const show of shows.filter((s) => !stopped.has(s.id))) checkName(show, 'show');
  const notices = openings.filter((o) => !o.manual && !stopped.has(o.id)); // 사람이 넣은 티켓은 묻지 않는다.
  for (const opening of notices) checkName(opening, 'opening');

  const sound = shows.filter((s) => !stopped.has(s.id));
  for (const opening of notices.filter((o) => !stopped.has(o.id))) {
    const show = clashOf(opening, sound);
    if (!show) continue;
    const key = `clash:${show.id}:${opening.id}`;
    const answer = said.get(key)?.about.facts === datesAndPlaces(show, opening) ? said.get(key).answer : null;
    if (!['kopis', 'both'].includes(answer)) stopped.add(show.id);
    if (!['site', 'both'].includes(answer)) stopped.add(opening.id);
    if (!answer) questions.push({ key, kind: 'clash', why: 'KOPIS와 티켓 소식에 적힌 날짜나 장소가 달라요.', show, opening });
  }
  return { questions, stopped, off, ask };
}

/* ---------- 대답 ---------- */

const CHOICES = { name: ['yes', 'no'], clash: ['kopis', 'site', 'both'], gone: ['off', 'on'] };

export const loadAnswers = (db) => db.prepare('SELECT * FROM answers ORDER BY created_at DESC').all().map(({ key, answer, about, created_at: at }) => ({ key, answer, about: JSON.parse(about), at }));

/** 저장해 둔 공연과 티켓에서 findDoubts가 찾은 것 */
export function readDoubts(db, answers = loadAnswers(db)) {
  const shows = db.prepare('SELECT * FROM shows WHERE artist IS NOT NULL ORDER BY start_date, title').all();
  const openings = db.prepare('SELECT * FROM openings WHERE artist IS NOT NULL ORDER BY open_at').all();
  return findDoubts({ shows, openings, known: new Map(loadArtists(db).map((a) => [a.name, a])), answers, cancels: loadCancels(db) });
}

/**
 * 대답을 적어 둔다. 이름이 맞다고 하면, 같은 회사가 여는 그 아티스트의 다른 공연도 묻지 않는다.
 * 묻지 않고 스스로 취소로 본 공연에도 아니라고 대답할 수 있다.
 */
export function answerTo(db, { key, answer }, now = new Date()) {
  const { questions, off } = readDoubts(db);
  const question = [...questions, ...[...off.values()].map(askGone)].find((q) => q.key === key);
  need(question, '그사이 풀린 질문이에요. 화면을 새로 고쳐 주세요.');
  const { kind, show, opening, cancel } = question;
  need(CHOICES[kind].includes(answer), '고를 수 없는 대답이에요.');
  const { id, artist, title } = show ?? opening;
  const about = {
    kind, id, artist, title, firms: firmsOf(show ?? {}),
    ...(kind === 'clash' && { site: opening.site, facts: datesAndPlaces(show, opening) }), ...(kind === 'gone' && { how: cancel.how, days: cancel.days }),
  };
  db.prepare('INSERT OR REPLACE INTO answers (key, answer, about, created_at) VALUES (?, ?, ?, ?)').run(key, answer, JSON.stringify(about), now.toISOString());
}

export function takeBack(db, key) {
  db.prepare('DELETE FROM answers WHERE key = ?').run(String(key));
}
