// 티켓 오픈 공지에서 오픈 시각, 공연 날짜, 장소를 읽는 규칙. 사이트마다 적는 방식이 달라서 줄마다 이름표를 찾아 읽는다.
import { RemoteError } from '../http.js';
import { decodeEntities, squeeze } from '../text.js';
import { dayRange, daysBetween, toYmd, weekday } from '../time.js';

// 제목에 <공연 이름>처럼 꺾쇠가 그대로 들어 있어서, 실제 HTML 태그만 골라 지운다.
const INLINE = /<\/?(?:a|b|em|font|i|img|small|span|strong|sub|sup|u)\b[^>]*>/gi;
const BLOCK = /<\/?(?:br|caption|col|colgroup|dd|div|dl|dt|h[1-6]|hr|li|ol|p|table|tbody|td|th|thead|tr|ul)\b[^>]*>/gi;
const LINE_END = /<br\s*\/?>|<\/(?:dd|div|dt|h[1-6]|li|p|tr)>/i;

export const plain = (html) => squeeze(decodeEntities(html.replace(INLINE, '').replace(BLOCK, ' ')));
/** 공지가 하나도 안 읽히면 화면이 바뀐 것이다. 조용히 넘기면 소식을 놓친 줄도 모른다. */
export function readable(site, rows) {
  if (!rows?.length) throw new RemoteError(`${site} 티켓 오픈 공지를 읽지 못했어요. 공지 화면이 바뀌었을 수 있어요.`);
  return rows;
}

export const linesOf = (html) => html.split(LINE_END).map(plain).filter(Boolean);

/** '[티켓오픈] 연극 <두 번째 아이> 3차 티켓 오픈 안내' -> '연극 <두 번째 아이> 3차' */
export function cleanTitle(title) {
  return squeeze(title.replace(/^\[\s*티켓\s*오픈\s*\]\s*/, '').replace(/\s*(?:티켓|예매)\s*오픈\s*(?:일정)?\s*(?:안내|공지)?\s*$/, ''));
}

const DATE = String.raw`(?:(\d{4}|\d{2})\s*[.년/-]\s*)?(\d{1,2})\s*[.월/-]\s*(\d{1,2})(?!\d)\s*[.일]?`;
const DAY = String.raw`\s*(?:\(\s*[월화수목금토일]\s*\)|[월화수목금토일]요일)?\s*`;
const TIME = String.raw`(오전|오후|낮|저녁|밤)?\s*(\d{1,2})\s*(?::\s*(\d{2})|시(?:\s*(\d{1,2})\s*분|\s*(반))?|(?=[AP]M))(?:\s*([AP]M))?`;
const WHEN = new RegExp(DATE + DAY + TIME, 'g');
const two = (n) => String(n).padStart(2, '0');

/** 해를 적지 않은 날짜는 공지를 올린 날(near)에서 가장 가까운 해로 본다. */
function ymd(year, month, day, near) {
  const make = (y) => `${y}-${two(month)}-${two(day)}`;
  if (year) return make(year.length === 2 ? `20${year}` : year);
  if (!near) return null;
  const y = Number(near.slice(0, 4));
  const far = (date) => Math.abs(daysBetween(near, date));
  return [y - 1, y, y + 1].map(make).sort((a, b) => far(a) - far(b))[0];
}

/** 글 속의 날짜와 시각을 차례대로 찾는다. label은 그 줄에서 시각 앞에 적힌 말이다. */
function readTimes(text, near) {
  const found = [];
  let from = 0;
  for (const m of text.matchAll(WHEN)) {
    const [all, year, month, day, halfWord, hourText, colon, minutes, thirty, ampm] = m;
    const half = halfWord ?? { AM: '오전', PM: '오후' }[ampm];
    const date = ymd(year, month, day, near);
    let hour = Number(hourText);
    if (/오후|저녁|밤/.test(half) && hour < 12) hour += 12;
    if (half === '오전' && hour === 12) hour = 0;
    if (!half && !colon && hour > 0 && hour < 8) hour += 12; // '2시 오픈'은 낮 두 시다.
    if (date && Number(month) <= 12 && Number(day) <= 31 && hour < 24) {
      found.push({ at: `${date} ${two(hour)}:${colon ?? two(minutes ?? (thirty ? 30 : 0))}`, label: text.slice(from, m.index).split('\n').at(-1) });
    }
    from = m.index + all.length;
  }
  return found;
}

/** '2026.12.28(월) 오후 6:00', '26.12.2.(수) 14시', '12월 18일(금) 오후 2시' -> '2026-12-28 18:00' */
export const parseWhen = (text, near) => readTimes(text ?? '', near)[0]?.at ?? null;

const BULLET = String.raw`^[\s※*▶■○●ㅇ·•-]*`;
const SHOW_WHEN = new RegExp(String.raw`${BULLET}공연\s*(?:일시|기간|날짜|일정|일자)\s*[:：]\s*`);
const SHOW_WHERE = new RegExp(String.raw`${BULLET}(?:공연\s*)?장소\s*[:：]\s*`);
const ANY_LABEL = new RegExp(String.raw`${BULLET}[가-힣][가-힣\s]{1,9}[:：]`);

/** 공연 날짜 안내에서 첫날과 마지막 날을 찾는다. 기간인데 끝을 읽지 못하면 null */
export function parseShowDates(text) {
  const full = [...text.matchAll(/(\d{4})\s*[.년/-]\s*(\d{1,2})\s*[.월/-]\s*(\d{1,2})/g)].map((m) => toYmd(`${m[1]}.${m[2]}.${m[3]}`));
  if (!full.length) return null;
  full.sort();
  if (full.length === 1 && /[~～]/.test(text)) {
    const tail = /[~～]\s*(?:(\d{1,2})\s*[.월]\s*)?(\d{1,2})\s*(?:일|\()/.exec(text);
    if (!tail) return null;
    const month = tail[1] ?? full[0].slice(5, 7);
    full.push(toYmd(`${full[0].slice(0, 4)}.${month}.${tail[2]}`));
    if (full[1] < full[0]) return null;
  }
  return { start: full[0], end: full.at(-1) };
}

/** '1/13(수) 19:30 1/14(목) 19:30'처럼 해 없이 회차를 늘어놓은 안내. near는 공지를 올린 날이고, 해는 요일이 맞는 것으로 고른다. */
export function parseShortDates(text, near) {
  const y = Number(near.slice(0, 4));
  const days = [...text.matchAll(/(\d{1,2})\s*[.월/]\s*(\d{1,2})\s*[.일]?\s*\(\s*([월화수목금토일])\s*\)/g)].map(([, month, day, name]) => (
    [y, y + 1, y - 1].map((year) => ymd(String(year), month, day)).find((date) => '일월화수목금토'[weekday(date)] === name) ?? ymd(null, month, day, near)
  )).sort();
  if (!days.length || (days.length === 1 && /[~～]/.test(text))) return null;
  return { start: days[0], end: days.at(-1) };
}

/** 이름표가 붙은 줄의 내용(own)과, 다음 이름표가 나올 때까지 이어지는 줄(more) */
function readLabel(lines, label) {
  const at = lines.findIndex((line) => label.test(line));
  if (at < 0) return { own: '', more: '' };
  const rest = lines.slice(at + 1, at + 9);
  const stop = rest.findIndex((line) => ANY_LABEL.test(line));
  return { own: lines[at].replace(label, '').trim(), more: (stop < 0 ? rest.slice(0, 5) : rest.slice(0, stop)).join(' ') };
}

export function readShow(lines, near) {
  const when = readLabel(lines, SHOW_WHEN);
  const where = readLabel(lines, SHOW_WHERE);
  const dates = parseShowDates(when.own || when.more) ?? (near ? parseShortDates(`${when.own} ${when.more}`, near) : null);
  return { showWhen: dates && dayRange(dates.start, dates.end), venue: where.own || where.more || null };
}

const OPENS = /오픈/;
// 여기부터는 티켓이 열리는 시각이 아니라 공연 시각이나 할인 기간이 적혀 있다.
const NOT_OPENS = /오픈\s*공연|공연\s*(?:정보|명|일시|기간|일정|일자|날짜|장소|시간)|관람|할인|예매처|공지\s?사항/;
const EARLY = /선\s?예매|선\s?오픈|유료|매니아|멤버십|팬\s?클럽/;

function presaleName(label) {
  const name = squeeze(label.replace(/\s*\([^)]*\)/g, '').replace(new RegExp(BULLET), '').replace(/\s*(?:티켓\s*|선\s?)?오픈.*$/, '').replace(/[:：]\s*$/, ''));
  if (!name || name.length > 24) return '선예매';
  return /선\s?예매/.test(name) ? name : `${name} 선예매`;
}

/** 공지에서 티켓이 열리는 시각을 읽는다. 유료회원처럼 먼저 사는 사람이 있으면 그 시각은 선예매로 나눈다. */
export function readOpenTimes(lines, near) {
  for (let at = lines.findIndex((line) => OPENS.test(line)); at >= 0 && at < lines.length; at += 1) {
    if (!OPENS.test(lines[at])) continue;
    const part = lines.slice(at, at + 8);
    const stop = part.findIndex((line) => NOT_OPENS.test(line));
    const times = readTimes((stop < 0 ? part : part.slice(0, stop)).join('\n'), near);
    if (!times.length) continue;
    const open = times.findLast((t) => !EARLY.test(t.label)) ?? times.at(-1);
    const early = times.find((t) => EARLY.test(t.label) && t.at < open.at);
    return { openAt: open.at, presaleName: early ? presaleName(early.label) : null, presaleAt: early?.at ?? null };
  }
  return { openAt: null, presaleName: null, presaleAt: null };
}
