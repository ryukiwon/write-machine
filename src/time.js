// 날짜는 모두 한국 시간 기준 'YYYY-MM-DD' 문자열로 다룬다. 한국은 서머타임이 없어 +9시간 고정이다.
const HOUR = 3600000;
const DAY = 24 * HOUR;
export const WEEK = ['일', '월', '화', '수', '목', '금', '토'];

export function kst(date = new Date()) {
  const iso = new Date(date.getTime() + 9 * HOUR).toISOString();
  return { date: iso.slice(0, 10), time: iso.slice(11, 16) };
}

/** '2026-12-28 18:00' 같은 한국 시각을 Date로 바꾼다. */
export function fromKst(text) {
  return new Date(`${text.slice(0, 10)}T${text.slice(11, 16) || '00:00'}:00+09:00`);
}

export function stamp(date = new Date()) {
  const { date: d, time } = kst(date);
  return `${d} ${time}`;
}

export function addDays(ymd, n) {
  return new Date(Date.parse(ymd) + n * DAY).toISOString().slice(0, 10);
}

export function daysBetween(from, to) {
  return Math.round((Date.parse(to) - Date.parse(from)) / DAY);
}

export function weekday(ymd) {
  return new Date(ymd).getUTCDay();
}

export function hoursSince(iso, now = new Date()) {
  return iso ? (now.getTime() - new Date(iso).getTime()) / HOUR : Infinity;
}

/** '2027-01-22' -> '1.22' */
export const monthDay = (ymd) => `${Number(ymd.slice(5, 7))}.${Number(ymd.slice(8, 10))}`;

/** '2027-01-22' -> '1.22(금)' */
export const shortDay = (ymd) => `${monthDay(ymd)}(${WEEK[weekday(ymd)]})`;

/** 여러 날 공연은 '1.22(금)–24(일)', 달이 바뀌면 '1.30(토)–2.1(월)' */
export function dayRange(from, to) {
  if (!to || from === to) return shortDay(from);
  const sameMonth = from.slice(0, 7) === to.slice(0, 7);
  const end = sameMonth ? shortDay(to).replace(/^\d+\./, '') : shortDay(to);
  return `${shortDay(from)}–${end}`;
}

/** '2027.1.17' / '20270117' / '2027-01-17' -> '2027-01-17' */
export function toYmd(text) {
  const m = /(\d{4})[.\-/]?\s*(\d{1,2})[.\-/]?\s*(\d{1,2})/.exec(text ?? '');
  if (!m) return null;
  return `${m[1]}-${m[2].padStart(2, '0')}-${m[3].padStart(2, '0')}`;
}
