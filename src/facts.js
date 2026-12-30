// 글에 적는 날짜, 시각, 장소. 전에 알던 것과 견줘서 무엇이 바뀌었는지 알아낸다.
import { datesOf } from './compose.js';
import { letters } from './text.js';
import { dayRange, daysBetween, shortDay } from './time.js';
import { shortVenue, tidyVenue } from './venues.js';

/** 한쪽이 '벡스코', 다른 쪽이 '벡스코 오디토리움'처럼 더 자세히 적었을 뿐이면 같은 곳이다. loose면 홀이 달라도 같은 건물이면 된다. */
export function samePlace(a, b, { loose = false } = {}) {
  return (loose ? [tidyVenue, shortVenue] : [tidyVenue]).some((name) => {
    const [x, y] = [letters(name(a)), letters(name(b))];
    return x.includes(y) || y.includes(x);
  });
}

/** 공연에서 글에 적는 것. 시각은 날짜마다 확실히 알 때만 있다. */
export const showFacts = (show) => ({
  날짜: dayRange(show.start_date, show.end_date),
  시각: datesOf(show)?.map((d) => d.times.join(', ')).join(' / ') ?? '',
  장소: show.venue,
});

/** '12.5(토)–3.14(일)' → ['2026-12-05', '2027-03-14']. 해는 적혀 있지 않아서 시작하는 해를 받는다. 모르는 모양이면 null */
export function datesIn(when, year) {
  const m = /^(\d+)\.(\d+)\([^)]*\)(?:–(?:(\d+)\.)?(\d+)\()?/.exec(when ?? '');
  if (!m) return null;
  const [from, to] = [Number(m[1]), Number(m[3] ?? m[1])];
  const ymd = (y, month, day) => `${y}-${String(month).padStart(2, '0')}-${day.padStart(2, '0')}`;
  return [ymd(year, from, m[2]), m[4] ? ymd(to < from ? year + 1 : year, to, m[4]) : ymd(year, from, m[2])];
}

/** 티켓 소식에 적힌 공연 날짜가 이 공연과 며칠 떨어져 있는지. 겹치면 0, 모르면 null */
export function daysApart(when, { start_date: start, end_date: end }) {
  const year = Number(start.slice(0, 4));
  const gaps = [year - 1, year, year + 1].map((y) => datesIn(when, y)).filter(Boolean)
    .map(([from, to]) => (from <= end && start <= to ? 0 : Math.min(Math.abs(daysBetween(to, start)), Math.abs(daysBetween(end, from)))));
  return gaps.length ? Math.min(...gaps) : null;
}

const moment = (at) => (at ? `${shortDay(at.slice(0, 10))} ${at.slice(11)}` : '');

/** 티켓 소식에서 글에 적는 것 */
export const openingFacts = (opening) => ({ 선예매: moment(opening.presale_at), '티켓 오픈': moment(opening.open_at) });

/**
 * 글에 적은 공연과 티켓을 나중에 견줄 수 있게 남긴다(posts.facts). until이 지나면 더 살펴보지 않는다.
 * 여럿을 모은 글과 노래 추천에는 공연 시각을, 한 달 모음에는 장소도 적지 않으므로 뺀다.
 * 한 달 모음은 그림을 함께 올렸으면(pictured) 글에 못 싣고 그림에만 적은 팀까지 남긴다.
 */
export const toldOf = ({ kind, shows, everyone = shows, events = [] }, { pictured = false } = {}) => [
  ...(pictured ? everyone : shows).filter((s) => !s.sample).map((s) => {
    const { 날짜, 시각, 장소 } = showFacts(s);
    const facts = kind === 'month' ? { 날짜 } : shows.length > 1 || kind === 'songs' ? { 날짜, 장소 } : { 날짜, 장소, 시각 };
    return { kind: 'show', id: s.id, name: s.artist, title: s.title, until: `${s.start_date} 23:59`, facts };
  }),
  ...events.map(({ id, artist, title, times }) => ({
    kind: 'open', id, name: artist, title, until: times.at(-1).at,
    facts: openingFacts({ presale_at: times.find((t) => t.mark)?.at, open_at: times.find((t) => !t.mark)?.at }),
  })),
];

/** 바뀐 것만 [{ fact, from, to }]로. 한쪽에 없는 것은 바뀌었는지 알 수 없어서 넘어간다. */
export function changesOf(before, after) {
  const same = (fact) => (fact === '장소' ? samePlace(before[fact], after[fact]) : before[fact] === after[fact]);
  return Object.keys(before).filter((fact) => before[fact] && after[fact] && !same(fact)).map((fact) => ({ fact, from: before[fact], to: after[fact] }));
}
