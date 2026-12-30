import { GENRES } from './genres.js';
import { wordsFor } from './remarks.js';
import { X_LIMIT, defuse, looksLikeUrl, squeeze, weight } from './text.js';
import { WEEK, addDays, dayRange, daysBetween, monthDay, shortDay, weekday } from './time.js';
import { shortArea, shortVenue, tidyVenue, whereIs } from './venues.js';

// 공정위 지침에 맞춰 광고 표시는 상품이 나오는 글의 맨 앞에, 줄이지 않고 넣는다.
export const DISCLOSURE = {
  coupang: '[광고] 이 포스팅은 쿠팡 파트너스 활동의 일환으로, 이에 따른 일정액의 수수료를 제공받습니다.',
  toss: '[광고] 토스쇼핑 쉐어링크 활동으로, 링크 구매 시 수수료를 지급받습니다.',
};
const POINTER = '준비물 링크는 댓글에 있어요 (광고)';
const SONG_POINTER = '앨범과 준비물 링크는 댓글에 있어요 (광고)';
const CREDIT = '자료 KOPIS';
const NAME_LIMIT = 44;
const LINE_NAME_LIMIT = 28;
const NEWS = '일정이 나왔어요';
const COUNT_DAYS = 30; // 남은 날을 세는 말은 한 달 안으로 다가온 공연에만 쓴다.

/** 이 글감으로는 X에 올릴 글을 쓸 수 없을 때 */
export class WriteError extends Error {}
const tooLong = () => new WriteError('글이 너무 길어서 줄일 수 없어요.');

const SITES = [
  [/놀유니버스|인터파크|interpark|^NOL/i, 'NOL 티켓'],
  [/티켓링크/, '티켓링크'],
  [/멜론/, '멜론티켓'],
  [/예스\s?24|yes24/i, 'YES24'],
  [/네이버/, '네이버 예약'],
];
export const siteName = (name) => SITES.find(([find]) => find.test(name))?.[1] ?? name;

function eventType(title, category) {
  if (/팬\s?미팅|fan\s?-?meet/i.test(title)) return '팬미팅';
  if (/팬\s?콘|fan\s?-?con/i.test(title)) return '팬콘서트';
  if (/쇼\s?케이스|showcase/i.test(title)) return '쇼케이스';
  if (category === 'festival' && /페스티벌|페스타|festival|festa/i.test(title)) return '페스티벌';
  if (category === 'jpop' || /내한/.test(title)) return '내한공연';
  return /콘서트|concert|투어|tour|라이브|live/i.test(title) ? '콘서트' : '공연';
}

/** '아이브 콘서트', '777 Festival', '뮤지컬 캣츠'. 이름이 이미 '페스티벌'이나 '파티'로 끝나면 덧붙이지 않는다. */
export function nameWithType({ artist: name, title, category }) {
  const { name: genre, stage } = GENRES[category];
  if (stage) return name.startsWith(genre) ? name : `${genre} ${name}`;
  return /(페스티벌|페스타|festival|festa|fes|콘서트|concert|공연|파티|party|라이브|live|음악회|연주회|독주회|독창회|리사이틀)$/i.test(name) ? name : `${name} ${eventType(title, category)}`;
}

/** '금요일(19:30), 토요일 ~ 일요일(18:00)' 안내를 날짜별 시각으로 푼다. 확실하지 않으면 null */
export function datesOf(show) {
  const span = daysBetween(show.start_date, show.end_date) + 1;
  if (span < 1 || span > 5) return null;
  const byDay = new Map();
  for (const part of show.times.split(/,\s*(?![^()]*\))/)) {
    const m = /^([^(*]+)\(([\d:,\s]+)\)$/.exec(part.trim());
    if (!m) continue;
    const times = m[2].split(',').map((t) => t.trim());
    const days = m[1].split('~').map((d) => WEEK.indexOf(d.trim()[0]));
    if (/공휴일|HOL/i.test(m[1])) { byDay.set('holiday', times); continue; }
    if (days.includes(-1)) continue;
    for (let d = days[0]; ; d = (d + 1) % 7) { byDay.set(d, times); if (d === days.at(-1)) break; }
  }
  const dates = [];
  for (let i = 0; i < span; i += 1) {
    const date = addDays(show.start_date, i);
    const times = byDay.get(weekday(date)) ?? byDay.get('holiday');
    if (times) dates.push({ date, times });
  }
  const complete = dates[0]?.date === show.start_date && dates.at(-1).date === show.end_date;
  return complete ? dates : null;
}

function hashtags(artist, category, count = 2) {
  if (!artist) return GENRES[category]?.tag ?? '#콘서트일정';
  const tags = [];
  for (const name of artist.names) {
    const tag = name.replace(/[\s.\-'!:/()~]/g, '');
    if (!/^[\p{L}\p{N}_]+$/u.test(tag) || /^\d+$/.test(tag)) continue;
    if (!tags.some((t) => t.toLowerCase() === tag.toLowerCase())) tags.push(tag);
  }
  // 한글 표기와 영문 표기를 하나씩 쓴다.
  const korean = tags.find((t) => /[가-힣]/.test(t));
  const latin = tags.find((t) => /^[\w]+$/.test(t));
  return [...new Set([tags[0], korean, latin].filter(Boolean))].slice(0, count).map((t) => `#${t}`).join(' ');
}

/** 문단 목록을 합치고, 넘치면 덜 중요한 문단(rank가 큰 것)부터 뺀다. 그래도 넘치면 null */
function assemble(blocks) {
  let kept = blocks.filter((b) => b.text);
  const join = () => kept.map((b, i) => (i === 0 ? '' : b.tight ? '\n' : '\n\n') + b.text).join('');
  while (weight(join()) > X_LIMIT) {
    const worst = Math.max(...kept.map((b) => b.rank));
    if (worst === 0) return null;
    kept = kept.filter((b) => b.rank !== worst);
  }
  return join();
}

/** 곁들이는 말(remarks.js)을 많이 넣은 것부터 써 보고, 글자 수에 맞는 첫 글을 쓴다. 말 때문에 공연 정보를 빼는 일은 없다. */
const WORD_SETS = [['intro', 'remark', 'wish'], ['intro', 'remark'], ['intro', 'wish'], ['remark', 'wish'], ['intro'], ['remark'], ['wish']];
function withWords(words, write) {
  for (const use of words ? WORD_SETS : []) {
    if (!use.every((key) => words[key])) continue;
    const say = (key) => (use.includes(key) ? words[key] : '');
    const text = write([say('intro'), say('remark')].filter(Boolean).join(' '), say('wish'));
    if (text && weight(text) <= X_LIMIT) return text;
  }
  return write('', '');
}

export function clip(text, limit) {
  if (weight(text) <= limit) return text;
  let out = '';
  for (const ch of text) {
    if (weight(`${out}${ch}…`) > limit) break;
    out += ch;
  }
  return `${out.trimEnd()}…`;
}

const cleanTitle = (title) => defuse(squeeze(title.replace(/\s+([)\]])/g, '$1')));

/** 공연 하나. 새로 나왔으면(fresh) 그렇게 알리고, 한 달 안으로 다가왔으면 남은 날을 센다. */
function showText({ show, fresh }, { artist, today, ads, words }) {
  const headline = nameWithType(show);
  const { stage } = GENRES[show.category];
  const event = defuse(stage && !fresh && daysBetween(show.start_date, show.end_date) > 2 ? `${headline} 개막` : headline);
  const left = daysBetween(today, show.start_date);
  const near = !fresh && left <= COUNT_DAYS;
  const soon = left > 1 ? `${event} D-${left}` : `${left ? '내일' : '오늘'}, ${event}`;
  const hook = near ? soon : `${event} ${fresh ? NEWS : '일정'}`;
  const mark = near ? (stage ? '🎭' : '🎤') : fresh ? '📢' : '📅';
  const title = cleanTitle(show.title);
  const bare = title.replace(/\s*\[[^\]]*\]/g, '');
  const daily = datesOf(show)?.map((d) => `📅 ${shortDay(d.date)} ${d.times.join(', ')}`).join('\n');
  const range = `📅 ${dayRange(show.start_date, show.end_date)}`;
  const sites = [...new Set(show.booking.map((b) => defuse(siteName(b.name))))].slice(0, 3);
  const write = (when, titleLimit, lead = '', wish = '') => {
    const talks = Boolean(lead || wish); // 말을 넣을 때는 예매처와 해시태그까지 다 들어가야 한다.
    return assemble([
      { text: `${mark} ${hook}`, rank: 0 },
      { text: lead, rank: 0 },
      { text: hook.includes(bare) ? '' : clip(title, titleLimit), rank: 0 },
      { text: when, rank: 0 },
      { text: `📍 ${clip(defuse(tidyVenue(show.venue)), 60)}`, rank: 0, tight: true },
      { text: sites.length ? `🎫 ${sites.join(', ')}` : '', rank: talks ? 0 : 1, tight: true },
      { text: wish, rank: 0 },
      { text: ads ? POINTER : '', rank: 0 },
      { text: CREDIT, rank: 0, tight: ads },
      { text: hashtags(artist, show.category), rank: talks ? 0 : 2, tight: true },
    ]);
  };
  // 여러 날 하는 긴 제목의 공연은 날짜를 한 줄로 묶고, 그래도 넘치면 제목을 줄인다.
  const text = withWords(words, (lead, wish) => write(daily ?? range, 90, lead, wish) ?? (lead || wish ? null : write(range, 90) ?? write(range, 40)));
  if (!text) throw tooLong();
  return { headline, text };
}

const byDate = (shows) => [...shows].sort((a, b) => a.start_date.localeCompare(b.start_date));

/** 한 줄에 하나씩, 자리가 되는 만큼 앞에서부터 싣는다. 한 줄이 더 들어가면 해시태그를 뺀다. shown은 실은 것. more는 못 실은 것을 건수로 알리는 말 */
function linesText({ head, rows, line, tail, tag, more = () => '', words }) {
  const tags = tag ? [tag, tag.split(' ')[0], ''] : [''];
  for (let count = rows.length; count > 0; count -= 1) {
    const shown = rows.slice(0, count);
    const body = [...shown.map(line), more(rows.length - count)].filter(Boolean).join('\n');
    for (const last of tags) {
      const write = (lead, wish) => [head, lead, body, wish, [...tail, last].filter(Boolean).join('\n')].filter(Boolean).join('\n\n');
      if (weight(write('', '')) <= X_LIMIT) return { text: withWords(words, write), shown };
    }
  }
  throw tooLong();
}

const tailOf = (ads) => [...(ads ? [POINTER] : []), CREDIT];

function listText({ headline, shows, tag }, { ads, words }) {
  const stage = shows.every((show) => GENRES[show.category].stage);
  return { headline, ...linesText({ head: `${stage ? '🎭' : '📅'} ${headline}`, rows: byDate(shows), line: showLine, tail: tailOf(ads), tag, words }) };
}

/** 여러 주 이어지는 공연은 요일을 뺀다. '1.21–3.20' */
function shortRange(from, to) {
  const text = dayRange(from, to);
  return daysBetween(from, to) > 6 ? text.replace(/\([^)]*\)/g, '') : text;
}

function showLine(show) {
  const area = shortArea(show.area);
  const place = shortVenue(show.venue);
  const away = area && area !== '서울' && !place.includes(area) ? ` [${area}]` : '';
  return `${shortRange(show.start_date, show.end_date)} ${clip(defuse(show.artist), LINE_NAME_LIMIT)} · ${defuse(place)}${away}`;
}

/** 한 달 동안 내한하는 이름들. 이름을 많이 싣도록 장소는 적지 않는다. rest는 이 글에 싣지 못한 이름 수 */
function monthText({ headline, shows, rest, tag }, { ads, words }) {
  const line = (show) => `${shortDay(show.start_date)}${show.more || show.end_date > show.start_date ? '부터' : ''} ${clip(defuse(show.artist), LINE_NAME_LIMIT)}`;
  const more = (left) => (left + rest ? `외 ${left + rest}팀` : '');
  return { headline, ...linesText({ head: `🌏 ${headline}`, rows: shows, line, tail: tailOf(ads), tag, more, words }) };
}

/** 투어. 한 이름의 공연을 도시마다 한 줄씩. rest는 이 글에 싣지 못한 공연 수 */
function tourText({ shows, category, fresh, rest = 0 }, { artist, ads, words }) {
  const headline = nameWithType(shows[0]);
  const line = (show) => `${shortRange(show.start_date, show.end_date)} ${defuse(whereIs(show, ' · '))}`;
  const head = fresh ? `📢 ${defuse(headline)} ${NEWS}` : `📅 ${defuse(headline)} 일정`;
  const more = (left) => (left + rest ? `외 ${left + rest}건` : '');
  return { headline, ...linesText({ head, rows: shows, line, tail: tailOf(ads), tag: hashtags(artist, category), more, words }) };
}

/** KOPIS 조건에 맞춰 센 기간과 기준을 적는다. */
function rankText({ headline, ranks, from, to, tag }, { ads, words }) {
  const line = (r) => `${r.rank}위 ${clip(defuse(r.name), LINE_NAME_LIMIT)} · ${monthDay(r.start)}${r.start === r.end ? '' : `–${monthDay(r.end)}`}${r.area ? ` ${shortArea(r.area)}` : ''}`;
  const basis = [`${CREDIT} · ${monthDay(from)}–${monthDay(to)} 발권 기준`, '전체 관객 수와 다를 수 있어요'];
  return { headline, ...linesText({ head: `🏆 ${headline}`, rows: ranks, line, tail: [...(ads ? [POINTER] : []), ...basis], tag, words }) };
}

function tipText({ headline, lines, tag }, { ads, words }) {
  const write = (_, wish) => [`🎒 ${headline}`, lines.join('\n'), wish, [...(ads ? [POINTER] : []), tag].join('\n')].filter(Boolean).join('\n\n');
  if (weight(write('', '')) > X_LIMIT) throw tooLong();
  return { headline, text: withWords(words, write) };
}

/** 노래 추천. 앞으로 하는 공연이 있으면 날짜와 장소를 함께 적는다. */
function songsText({ headline, intro, songs, shows: [next] }, { artist, ads, words }) {
  const write = (_, wish) => [
    `🎧 ${defuse(headline)}`, intro, songs.map((song) => `· ${defuse(song)}`).join('\n'),
    next ? `다음 공연 ${dayRange(next.start_date, next.end_date)} ${defuse(whereIs(next))}` : '', wish,
    [...(ads ? [SONG_POINTER] : []), ...(next ? [CREDIT] : []), hashtags(artist, artist?.category)].filter(Boolean).join('\n'),
  ].filter(Boolean).join('\n\n');
  if (weight(write('', '')) > X_LIMIT) throw tooLong();
  return { headline, text: withWords(words, write) };
}

/** 티켓 하나. 선예매와 일반예매가 며칠 사이면 시각을 나란히 적는다. */
function openBlock({ times, sites, title }) {
  const lines = times.map(({ at, label }) => `${shortDay(at.slice(0, 10))} ${at.slice(11)}${label ? ` ${label}` : ''}`);
  return `${lines.join('\n')} (${[...new Set(sites.map(siteName))].join(', ')})\n${clip(cleanTitle(title), 70)}`;
}

function openText({ headline, events }, { ads, words }) {
  const days = [...new Set(events.map((e) => e.dayWord))].join('·');
  const blocks = events.map(openBlock);
  const { showWhen, venue, sites, artist, title, category } = events[0];
  // 공연 날짜를 모르면 장소만 적는다. 그 공연장에서 직접 파는 티켓이면 같은 이름을 되풀이하지 않는다.
  const about = clip(defuse(squeeze([showWhen, showWhen || !sites.includes(venue) ? venue : ''].filter(Boolean).join(' '))), 80);
  // 한 건이면 공연 날짜와 장소까지 적고, 자리가 모자라면 그것부터 뺀다. 여러 건이면 뒤의 것부터 뺀다.
  const tries = blocks.map((_, i) => ({ count: blocks.length - i, extra: '' }));
  if (blocks.length === 1 && about) tries.unshift({ count: 1, extra: `\n${showWhen ? '공연' : '장소'} ${about}` });
  // 한 건이면 첫 줄에 누구의 티켓인지 적는다. 이름이 길어서 넘치면 뺀다.
  const plain = `🎫 ${days} 티켓 오픈`;
  const named = blocks.length === 1 && category ? `🎫 ${days}, ${defuse(nameWithType({ artist, title, category }))} 티켓 오픈` : plain;
  for (const { count, extra, head } of [...tries.map((t) => ({ ...t, head: named })), ...tries.map((t) => ({ ...t, head: plain }))]) {
    const write = (lead, wish) => [
      head, blocks.slice(0, count).join('\n\n') + extra, [lead, wish].filter(Boolean).join(' '),
      ['시각은 예매처 사정으로 바뀔 수 있어요', ...(ads ? [POINTER] : [])].join('\n'),
    ].filter(Boolean).join('\n\n');
    if (weight(write('', '')) <= X_LIMIT) return { headline, text: withWords(words, write), shown: events.slice(0, count) };
  }
  throw tooLong();
}

/** 취소(off), 연기(later), 까닭을 모르고 KOPIS에서 내려간 것(gone)을 알리는 말 */
const CANCELLED = {
  off: { head: '취소된 공연이 있어요', mark: '취소', tail: '환불은 예매처 안내를 확인해 주세요' },
  later: { head: '미뤄진 공연이 있어요', mark: '연기', tail: '예매한 표는 예매처 안내를 확인해 주세요' },
  gone: { head: '일정에서 빠진 공연이 있어요', mark: '일정에서 빠짐', tail: '취소나 연기일 수 있으니 예매처에서 확인해 주세요' },
};
const creditOf = ({ kind, cancel }) => {
  if (!cancel) return kind === 'show' && CREDIT;
  return cancel.source === 'KOPIS' ? CREDIT : `출처 ${cancel.source}${cancel.written ? ` ${monthDay(cancel.written)}` : ''}`;
};

/**
 * 이미 올린 글에 다는, 바뀐 것을 알리는 댓글. news는 공연이나 티켓마다 바뀐 것(changes)이나 취소된 근거(cancel)다.
 * 자리가 모자라면 앞의 것부터 싣는다. shown은 실은 것
 */
export function composeFix(news) {
  // 같은 건물에서 홀만 바뀌었으면 홀까지 적는다.
  const placesOf = (from, to) => [from, to].map(shortVenue(from) === shortVenue(to) ? tidyVenue : shortVenue);
  const linesOf = ({ kind, cancel, facts, changes }) => {
    if (!cancel) return changes.map(({ fact, from, to }) => `${fact} ${(fact === '장소' ? placesOf(from, to) : [from, to]).join(' → ')}`);
    if (kind === 'open') return [`${facts['티켓 오픈'] || facts.선예매}에 티켓이 열릴 예정이던 공연이에요`];
    return [[facts.날짜, facts.장소 && shortVenue(facts.장소), CANCELLED[cancel.how].mark].filter(Boolean).join(' ')];
  };
  const block = (item) => [clip(cleanTitle(item.title), 70), ...linesOf(item)].map(defuse).join('\n');
  for (let count = news.length; count > 0; count -= 1) {
    const shown = news.slice(0, count);
    const [how, ...others] = new Set(shown.map((item) => item.cancel?.how));
    const head = how && !others.length ? CANCELLED[how].head : shown.every((item) => item.kind === 'open' && !item.cancel) ? '티켓 오픈 시각이 바뀌었어요' : '일정이 바뀌었어요';
    const notes = new Set([...shown.map((item) => item.cancel && CANCELLED[item.cancel.how].tail), ...shown.map(creditOf)].filter(Boolean));
    const text = [`📢 ${head}`, ...shown.map(block), [...notes].join('\n')].filter(Boolean).join('\n\n');
    if (weight(text) <= X_LIMIT) return { text, shown };
  }
  throw tooLong();
}

const WRITERS = {
  open: openText,
  show: (topic, more) => (topic.shows.length > 1 ? tourText(topic, more) : showText({ show: topic.shows[0], fresh: topic.fresh }, more)),
  again: ({ shows: [show] }, more) => showText({ show, fresh: false }, more),
  list: listText,
  small: listText,
  month: monthText,
  rank: rankText,
  tip: tipText,
  songs: songsText,
};

/** 글 하나에 다 들어가는 공연이나 티켓만. 남은 것은 다음 글에서 알린다. */
export const whatFits = (topic, more) => WRITERS[topic.kind](topic, { ...more, ads: true }).shown;

/** 글감(topic)을 본문으로 쓴다. artist는 해시태그에 쓸 아티스트, ads는 댓글에 상품 링크가 붙는지, turn은 곁들일 말의 차례(remarks.js의 turnOf)이고 없으면 말을 붙이지 않는다. */
export function composeMain(topic, { artist, today, ads, turn = null }) {
  const { headline, text } = WRITERS[topic.kind](topic, { artist, today, ads, words: turn === null ? null : wordsFor(topic, { today, turn }) });
  // 본문에는 링크를 넣지 않는다. X API로 올릴 때는 링크가 섞이면 요금이 13배가 된다.
  if (looksLikeUrl(text)) throw new WriteError('본문에 링크로 바뀔 수 있는 글자가 들어 있어요.');
  return { headline, text };
}

/** 실제로 나갈 본문. 사람이 고친 문구(text)가 있으면 그대로 쓰되, 댓글이 달리지 않으면 댓글을 가리키는 줄은 뺀다. */
export function writeMain({ topic, text }, { artist, today, ads, turn }) {
  if (!text) return composeMain(topic, { artist, today, ads, turn }).text;
  if (ads) return text;
  return text.split('\n').filter((line) => ![POINTER, SONG_POINTER].includes(line.trim())).join('\n').replace(/\n{3,}/g, '\n\n').trim();
}

export function composeReply({ platform, links }) {
  if (!links.length) return null;
  const used = [];
  let text = `${DISCLOSURE[platform]}\n`;
  for (const link of links) {
    const next = `${text}\n${clip(defuse(squeeze(link.name)), NAME_LIMIT)}\n${link.url}`;
    if (weight(next) > X_LIMIT) break;
    text = next;
    used.push(link.id);
  }
  return used.length ? { text, linkIds: used } : null;
}
