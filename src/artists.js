import { readFileSync } from 'node:fs';
import { GENRES, fieldName, guessGenre, guessWork } from './genres.js';
import { squeeze } from './text.js';

const HANGUL = /^[가-힣\s]+$/;
const LATIN = /^[\x20-\x7e\u00c0-\u024f]+$/;

// 가수의 노래를 다른 사람이 들려주거나 화면으로 보는 행사, 어린이 공연. 어느 장르에도 넣지 않는다.
const NOT_A_CONCERT = /캔들라이트|candlelight|커버\s?(댄스|밴드|공연)|모창|필름\s?콘서트|상영회|어린이|가족극|가족\s?뮤지컬|랜덤\s?플레이|DJ\s?파티/i;
// 제목에 가수 이름이 있어도 본인 공연이 아닐 때가 많은 말
const NOT_THEIRS = /트리뷰트|tribute|헌정|오케스트라|orchestra|필하모닉|클래식|뮤지컬|연극|발레|서커스|전시|피아노로|재즈로/i;
// 그래도 '이은미 콘서트 with 오케스트라'처럼 이름 바로 뒤에 공연이 오고 연주자가 덧붙으면 본인 공연이다.
const WITH_PLAYERS = /^\s*(?:(?:전국\s?투어|단독|연말|송년|신년|새해)\s*)*(?:콘서트|공연|투어)\s*(?:with|&)\s/i;
// '터치드 단독 콘서트: HIGHLIGHT Ⅴ'의 콜론 앞부분. 뒤의 부제에는 흔한 영어 단어가 가수 이름처럼 들어간다.
const BEFORE_SUBTITLE = /^[^:]*(콘서트|concert|투어|tour|공연|라이브|live|팬\s?미팅|팬\s?콘|fan\s?-?(meet|con)|쇼케이스|showcase)[^:]*(?=:)/i;
// 뮤지컬, 연극, 클래식 가운데 무대에서 하는 공연이 아닌 것
const NOT_ON_STAGE = /영상화|상영회|패키지|시즌권|어린이|가족극|가족\s?뮤지컬|캔들라이트|candlelight/i;
// 이 말 뒤에 나오는 이름은 함께 나오는 손님이다. '크라잉넛 with 국카스텐'은 크라잉넛의 공연이다.
export const GUESTS = /(?:^|\s)(?:with|feat\.?|ft\.?|게스트)\s/i;
const CALLED_OFF = /(?<![가-힣])(?:(?:공연|일정|잠정)\s?)*(?:취소|연기)(?=[\s)\]]|$)/; // 연극 '생활연기'는 아니다.

// 제목의 맨 앞(지역과 연도 다음), 또는 쉼표나 쌍점 바로 뒤
const AT_HEAD = '(?<=^(?:\\[[^\\]]*\\]\\s*)?(?:\\d{4}년?\\s+)?|[:,]\\s*)';

function parseAlias(raw) {
  const exact = raw.startsWith('=');
  const atHead = raw.startsWith('^');
  const text = squeeze(raw.replace(/^[=^]/, '')).normalize('NFKC');
  const body = text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/ /g, '\\s*');
  let pattern = body;
  if (LATIN.test(text)) pattern = `(?<![A-Za-z0-9])${body}(?![A-Za-z0-9])`;
  else if (HANGUL.test(text)) pattern = `(?<![가-힣])${body}${text.length <= 2 ? '(?![가-힣])' : ''}`;
  return { text, exact, find: new RegExp((atHead ? AT_HEAD : '') + pattern, exact ? 'u' : 'iu') };
}

export function makeArtist(name, category, marks = []) {
  // '-'로 시작하는 표기는 이름이 겹치는 다른 가수. (웬디 | -웬디 완더)
  const others = marks.filter((a) => a.startsWith('-')).map((a) => parseAlias(a.slice(1)));
  const aliases = marks.filter((a) => !a.startsWith('-'));
  // 이름에 '='나 '^'를 붙인 표기가 따로 있으면 그 표기만 쓴다. (KEY | =KEY)
  const strict = aliases.some((a) => /^[=^]/.test(a) && a.slice(1) === name);
  const terms = strict ? aliases : [name, ...aliases];
  const names = [name, ...aliases.map((a) => a.replace(/^[=^]/, ''))];
  const korean = names.find((n) => /[가-힣]/.test(n));
  return { name, category, names, searchName: korean ?? name, aliases: terms.map(parseAlias), others };
}

export function parseArtistFile(text) {
  const list = [];
  let category = null;
  for (const line of text.split(/\r?\n/)) {
    const clean = line.trim();
    if (!clean || clean.startsWith('#')) continue;
    const head = /^\[(\w+)\]$/.exec(clean);
    if (head) { category = head[1]; continue; }
    const [name, ...aliases] = clean.split('|').map((part) => part.trim()).filter(Boolean);
    list.push(makeArtist(name, category, aliases));
  }
  return list;
}

let builtIn;
export function loadArtists(db) {
  builtIn ??= parseArtistFile(readFileSync(new URL('./data/artists.txt', import.meta.url), 'utf8'));
  const added = db.prepare('SELECT name, category, aliases FROM artists').all()
    .map((row) => makeArtist(row.name, row.category, JSON.parse(row.aliases)));
  const names = new Set(added.map((a) => a.name));
  return [...added, ...builtIn.filter((a) => !names.has(a.name))];
}

/**
 * 제목에서 가장 길게 일치하는 아티스트를 찾는다. 'EXO-KASE'는 'EXO'보다 우선한다.
 * 행사 이름이 있으면 출연하는 가수보다, 주인공이 있으면 손님보다 먼저 쓴다. blocked는 이름이 있지만 본인 공연이 아니라는 뜻이다.
 */
function search(text, artists) {
  const theirs = !NOT_THEIRS.test(text);
  const main = BEFORE_SUBTITLE.exec(text)?.[0] ?? text;
  const guests = GUESTS.exec(text)?.index ?? Infinity;
  let best = null;
  let blocked = false;
  for (const artist of artists) {
    if (artist.others.some((other) => other.find.test(text))) continue;
    const { plays, events } = GENRES[artist.category] ?? {};
    for (const alias of artist.aliases) {
      const hit = alias.find.exec(alias.exact ? main : text);
      if (!hit) continue;
      if (!theirs && !plays && !events && !WITH_PLAYERS.test(text.slice(hit.index + hit[0].length))) { blocked = true; continue; }
      const length = hit[0].length + (events ? 200 : 0) + (hit.index < guests ? 100 : 0);
      if (!best || length > best.length) best = { artist, length };
    }
  }
  return { artist: best?.artist ?? null, blocked };
}

export const isCalledOff = (title) => CALLED_OFF.test(title.normalize('NFKC'));
const isShow = (text) => !NOT_A_CONCERT.test(text) && !CALLED_OFF.test(text);

export function matchArtist(title, artists) {
  const text = title.normalize('NFKC');
  return isShow(text) ? search(text, artists).artist : null;
}

/** KOPIS가 뮤지컬(musical), 연극(play), 클래식(classic)으로 나눠 둔 공연. 장르는 그대로 믿고 이름만 찾는다. */
function classifyField(text, field, artists) {
  if (NOT_ON_STAGE.test(text) || CALLED_OFF.test(text)) return null;
  // 가수와 이름이 같은 연주자가 많아서, 클래식에서는 연주자와 행사 이름만 찾는다.
  const players = field === 'classic' ? artists.filter(({ category }) => GENRES[category].plays || GENRES[category].events) : [];
  return search(text, players).artist ?? { category: field, name: fieldName(text, field) };
}

/**
 * 공연 하나를 부를 이름(name)과 장르(category). field는 KOPIS의 분야이고, 대중음악이거나 모르면 'music'이다.
 * 아는 아티스트가 없으면 제목과 KOPIS의 내한, 축제 표시로 가린다. 모르겠으면 null
 */
export function classify({ title, visit, festival, field = 'music' }, artists) {
  const text = title.normalize('NFKC');
  if (field !== 'music') return classifyField(text, field, artists);
  if (!isShow(text)) return null;
  const { artist, blocked } = search(text, artists);
  if (artist) return artist;
  const guess = blocked ? guessWork(text) : guessGenre(text, { visit: Boolean(visit), festival: Boolean(festival) });
  return guess?.name ? guess : null;
}
