// 글과 함께 올리는 일정 그림. 공연 포스터와 가수 사진에는 주인이 있어서 쓰지 않고, 글에 적은 사실만으로 입장권 모양을 그린다.
import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { promisify } from 'node:util';
import { datesOf, nameWithType, siteName } from './compose.js';
import { DATA_DIR } from './db.js';
import { GENRES } from './genres.js';
import { squeeze } from './text.js';
import { WEEK, dayRange, daysBetween, monthDay, weekday } from './time.js';
import { shortArea, shortVenue, tidyVenue, whereIs } from './venues.js';

/** 그린 그림을 모아 두는 곳 */
export const CARDS = join(DATA_DIR, 'cards');
export const SIZE = { width: 1080, height: 1350 };
const KEEP_DAYS = 30;
const CREDIT = '자료 KOPIS';
const ALT_LIMIT = 1000; // X가 받는 그림 설명의 길이
const DRAW_LIMIT = 40000;
const FLAT = 6; // 이보다 많으면 곁들이는 말을 이름 옆에 붙이고,
const COLUMN = 12; // 이보다 많으면 두 단으로 나눈다.

/** 계정이 맡은 첫 장르의 두 가지 색. 앞은 바탕, 뒤는 글자와 아래쪽 절취권이고 티켓 소식에서는 서로 바꾼다. */
export const TONES = {
  idol: ['#b8004f', '#ffe96b'],
  hiphop: ['#141414', '#ff7f1f'],
  jpop: ['#0a37c4', '#ffd3e3'],
  trot: ['#ffd23f', '#9c0a1c'],
  ballad: ['#133b5c', '#ffc7b0'],
  band: ['#0a5a3a', '#eeff7a'],
  world: ['#4a1fb8', '#8ff2cb'],
  retro: ['#74290b', '#ffc27d'],
  jazz: ['#1a1f63', '#ffa071'],
  classic: ['#5c0e2a', '#f4dab2'],
  musical: ['#ab1029', '#ffeec2'],
  play: ['#17423e', '#ffba52'],
  festival: ['#00635a', '#ffe14a'],
  subculture: ['#5619a6', '#c9ff6e'],
};

const span = (from, to) => (from === to ? monthDay(from) : `${monthDay(from)}–${from.slice(0, 7) === to.slice(0, 7) ? Number(to.slice(8)) : monthDay(to)}`);
const week = (day) => WEEK[weekday(day)];
const weeks = (from, to) => (from === to ? week(from) : daysBetween(from, to) > 6 ? '' : `${week(from)}–${week(to)}`);
const countdown = (today, day) => ['오늘', '내일'][daysBetween(today, day)] ?? `D-${daysBetween(today, day)}`;

/** '아이브 콘서트'를 크게 쓸 이름과 뒤에 붙는 말로 나눈다. */
function nameParts(show) {
  const { stage, name: genre } = GENRES[show.category];
  if (stage) return { name: show.artist, type: show.artist.startsWith(genre) ? '' : genre };
  return { name: show.artist, type: nameWithType(show).slice(show.artist.length).trim() };
}

/** '부산 벡스코 오디토리움'처럼 홀까지. 서울은 적지 않는다. */
const fullPlace = ({ area, venue }) => {
  const [region, place] = [shortArea(area), tidyVenue(venue)];
  return !region || region === '서울' || place.includes(region) ? place : `${region} ${place}`;
};

function showCard({ shows: [show], fresh }, { today }) {
  const parts = nameParts(show);
  const title = squeeze(show.title.replace(/\s*\[[^\]]*\]/g, ''));
  const known = [parts.name, parts.type].filter((word) => title.includes(word)).join(' ').length;
  const days = datesOf(show)?.map(({ date, times }) => ({ big: monthDay(date), small: `${week(date)} ${times.join(', ')}` }))
    ?? [{ big: span(show.start_date, show.end_date), small: weeks(show.start_date, show.end_date) }];
  return {
    ...parts, note: title.length > known + 2 ? title : '', days, place: fullPlace(show),
    stub: { big: fresh ? '새 일정' : countdown(today, show.start_date), lines: [[...new Set(show.booking.map((b) => siteName(b.name)))].slice(0, 3).join(', '), CREDIT] },
  };
}

const row = (show) => ({ lead: span(show.start_date, show.end_date), week: weeks(show.start_date, show.end_date), name: show.artist, side: whereIs(show, ' · ') });

function tourCard({ shows, rest = 0, fresh }, { today }) {
  return {
    ...nameParts(shows[0]), rows: shows.map((s) => ({ ...row(s), name: shortArea(s.area) || shortVenue(s.venue), side: s.area ? shortVenue(s.venue) : '' })), rest: rest ? `외 ${rest}건` : '',
    stub: { big: fresh ? '새 일정' : countdown(today, shows[0].start_date), lines: [`공연 ${shows.length + rest}건`, CREDIT] },
  };
}

function listCard({ shows, headline }) {
  const days = shows.flatMap((s) => [s.start_date, s.end_date]).sort();
  return {
    name: headline.replace(/\s*\([^)]*\)$/, ''), type: '', rows: [...shows].sort((a, b) => a.start_date.localeCompare(b.start_date)).map(row),
    stub: { big: `공연 ${shows.length}건`, lines: [dayRange(days[0], days.at(-1)), CREDIT] },
  };
}

function openCard({ events }, { today }) {
  const moment = (at) => ({ big: at.slice(11), small: `${monthDay(at.slice(0, 10))} ${week(at.slice(0, 10))}` });
  const dayOf = (at) => ['오늘', '내일'][daysBetween(today, at.slice(0, 10))] ?? monthDay(at.slice(0, 10));
  const [{ artist, title, category, times, sites, showWhen, venue }] = events;
  if (events.length > 1) {
    return {
      name: `${[...new Set(events.map((e) => dayOf(e.times[0].at)))].join('·')} 티켓 오픈`, type: '',
      rows: events.map((e) => ({ lead: e.times[0].at.slice(11), week: moment(e.times[0].at).small, name: e.artist, side: [...new Set(e.sites.map(siteName))].join(', ') })),
      stub: { big: `${events.length}건`, lines: ['시각은 예매처 사정으로 바뀔 수 있어요'] },
    };
  }
  return {
    name: category ? nameWithType({ artist, title, category }) : artist, type: '티켓 오픈', note: '',
    days: times.map(({ at, label }) => ({ ...moment(at), small: [moment(at).small, label].filter(Boolean).join(' ') })), place: [...new Set(sites.map(siteName))].join(', '),
    stub: { big: dayOf(times[0].at), lines: [showWhen && `공연 ${showWhen}`, venue && shortVenue(venue), '시각은 바뀔 수 있어요'] },
  };
}

const KINDS = {
  show: (topic, more) => (topic.shows.length > 1 ? tourCard : showCard)(topic, more),
  again: (topic, more) => showCard({ ...topic, fresh: false }, more),
  list: listCard,
  small: listCard,
  open: openCard,
  month: ({ headline, everyone }) => ({
    name: headline.replace(/\s*\d+팀$/, ''), type: '', rows: everyone.map((s) => ({ lead: monthDay(s.start_date), week: `${week(s.start_date)}${s.more || s.end_date > s.start_date ? '부터' : ''}`, name: s.artist, side: '' })),
    stub: { big: `${everyone.length}팀`, lines: [dayRange(everyone[0].start_date, everyone.at(-1).start_date), CREDIT] },
  }),
  rank: ({ headline, ranks, from, to }) => ({
    name: headline, type: '', rows: ranks.map((r) => ({ lead: String(r.rank), name: r.name, side: span(r.start, r.end) })),
    stub: { big: span(from, to), lines: ['발권 기준', '전체 관객 수와 다를 수 있어요', CREDIT] },
  }),
  tip: ({ headline, lines }) => ({
    name: headline, type: '', rows: lines.map((line) => { const [, lead = '', name] = /^(?:(✔|\d+)\.?\s+)?(.*)$/.exec(line); return { lead: lead === '✔' ? 'check' : lead, name, side: '' }; }),
    stub: { big: '저장해 두세요', lines: [] },
  }),
  songs: ({ headline, songs, shows: [next] }, { today }) => ({
    name: headline, type: '', rows: songs.map((name, i) => ({ lead: String(i + 1), name, side: '' })),
    stub: next ? { big: countdown(today, next.start_date), lines: [dayRange(next.start_date, next.end_date), shortVenue(next.venue), CREDIT] } : { big: '어떤 곡이 좋아요?', lines: [] },
  }),
};

/** 직접 쓴 글처럼 그릴 것이 없는 글이 아닌지 */
export const canDraw = (kind) => Object.hasOwn(KINDS, kind);

/** 이 글감으로 그릴 그림의 내용. 그릴 것이 없으면 null. tone은 계정이 맡은 첫 장르 */
export function cardOf(topic, { today, tone }) {
  const card = KINDS[topic.kind]?.(topic, { today });
  return card ? { kind: topic.kind, key: topic.topic, tone, ...card } : null;
}

/* ---------- 그리기 ---------- */

const esc = (text) => String(text).replace(/[&<>"]/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[ch]);
/** '전', '것'처럼 앞말에 기대는 말이 줄 맨 앞에 오지 않게 붙인다. */
const together = (text) => text.replace(/ (?=(?:것|전에?|때|날|수)(?: |$))/g, '\u00a0');
const tag = (name, inside, more = '') => (inside ? `<${name}${more}>${inside}</${name}>` : '');

/** 무대 조명을 인쇄한 것 같은 망점. 글감마다 모양이 다르지만 같은 글감이면 늘 같다. */
function halftone({ kind, key }) {
  const [shape, across, down, wide] = createHash('sha256').update(key).digest();
  const [x0, y0, reach] = [820 + across, 420 + 1.6 * down, 430 + 0.6 * wide];
  const glow = [
    (d) => 1 - d / reach, // 둥근 빛
    (d) => 1 - Math.abs(d - reach * 0.62) / (reach * 0.3), // 고리
    (d) => (1 - d / (reach * 1.25)) * (0.5 + 0.5 * Math.cos(d / 34)), // 퍼지는 물결
  ][kind === 'songs' ? 2 : shape % 3];
  const dots = [];
  for (let row = 0; row < 58; row += 1) {
    for (let col = 0; col < 28; col += 1) {
      const [x, y] = [col * 40 + (row % 2) * 20, row * 20];
      const r = 15 * Math.sqrt(Math.max(0, glow(Math.hypot(x - x0, y - y0))));
      if (r > 2) dots.push(`<circle cx="${x}" cy="${y}" r="${r.toFixed(1)}"/>`);
    }
  }
  return `<svg viewBox="0 0 1080 1082" aria-hidden="true">${dots.join('')}</svg>`;
}

const CHECK = '<svg class="check" viewBox="0 0 24 24" aria-hidden="true"><path d="m4 12.500 5.500 5.500L20 7"/></svg>';

function rowsHtml({ rows, rest = '' }) {
  const line = ({ lead, week: day = '', name, side }) => tag('li', `${tag('b', `${lead === 'check' ? CHECK : esc(lead)}${tag('small', esc(day))}`)}<p>${tag('strong', esc(name))}${tag('span', esc(side))}</p>`);
  const plain = rows.every((r) => !r.side);
  return tag('ol', rows.map(line).join('') + tag('li', tag('p', tag('span', esc(rest)))), ` data-fit="26 ${plain ? 92 : 78}" data-line="${rows.length > COLUMN ? 32 : rows.length > 3 ? 46 : 62}" class="${rows.length > COLUMN ? 'two' : rows.length > FLAT ? 'flat' : ''}"`);
}

const daysHtml = (days) => tag('ul', days.map(({ big, small }) => tag('li', `<b>${esc(big)}</b>${tag('span', esc(small))}`)).join(''), ` class="n${days.length}"`);

const STYLE = readFileSync(new URL('card.css', import.meta.url), 'utf8');

/** 그림 안에서 돈다. 글꼴을 다 받은 뒤, data-fit의 범위 안에서 칸에 꼭 맞는 가장 큰 글자 크기를 찾는다. */
function fit() {
  const inside = (el) => el.scrollHeight <= el.clientHeight && el.scrollWidth <= el.clientWidth;
  document.fonts.ready.then(() => {
    for (const el of document.querySelectorAll('[data-fit]')) {
      let [low, high] = el.dataset.fit.split(' ').map(Number);
      const at = (size) => { el.style.fontSize = `${size}px`; return inside(el); };
      if (el.dataset.line && !at(el.dataset.line)) el.classList.add('wrap'); // 한 줄로는 너무 작아지면 줄을 바꾼다.
      while (high - low > 1) {
        const size = (low + high) / 2;
        if (at(size)) low = size; else high = size;
      }
      at(low);
    }
  });
}

/** 혼자서 열리는 화면 하나. nonce는 대시보드에서 보여 줄 때만 쓴다. */
export function cardHtml(card, { nonce = '' } = {}) {
  const [paper, ink] = card.kind === 'open' ? TONES[card.tone].toReversed() : TONES[card.tone];
  const mark = nonce && ` nonce="${nonce}"`;
  const { name, type, note, days, place, rows, stub } = card;
  return `<!doctype html>
<html lang="ko">
<meta charset="utf-8">
<title>${esc(name)}</title>
<link rel="stylesheet" href="https://cdn.jsdelivr.net/npm/@fontsource/black-han-sans@5.2.5/index.css">
<link rel="stylesheet" href="https://cdn.jsdelivr.net/npm/pretendard@1.3.9/dist/web/variable/pretendardvariable-dynamic-subset.css">
<style${mark}>:root { --paper: ${paper}; --ink: ${ink}; }
${STYLE}</style>
<main class="${!rows ? 'one' : rows.length > 3 ? 'many' : 'many few'}">
${halftone(card)}
<h1 data-fit="${!rows ? '60 330' : rows.length > 3 ? '40 132' : '40 210'}">${esc(together(name))}${type ? ` <em>${esc(type)}</em>` : ''}</h1>
${rows ? rowsHtml(card) : `${tag('p', esc(note), ' class="note"')}${daysHtml(days)}${tag('p', esc(place), ' class="place"')}`}
</main>
<footer>${tag('strong', esc(stub.big), ' data-fit="60 150"')}${tag('p', stub.lines.filter(Boolean).map((line) => `<span>${esc(line)}</span>`).join(''), ' data-fit="26 42"')}</footer>
<script${mark}>(${fit})()</script>
</html>
`;
}

/** 그림을 볼 수 없는 사람에게 읽어 줄 말. 그림에 적힌 것을 그대로 옮긴다. */
export function altOf({ name, type, note, days = [], place, rows = [], rest, stub }) {
  const lines = [
    `입장권 모양의 일정 그림. ${[name, type].filter(Boolean).join(' ')}`, note, days.map(({ big, small }) => `${big} ${small}`.trim()).join(', '), place,
    ...rows.map((r) => [r.lead === 'check' ? '' : r.lead, r.week, r.name, r.side].filter(Boolean).join(' ')), rest, [stub.big, ...stub.lines].filter(Boolean).join(', '),
  ];
  const text = lines.filter(Boolean).join('\n');
  return text.length > ALT_LIMIT ? `${text.slice(0, ALT_LIMIT - 1)}…` : text;
}

/** Windows에 들어 있는 엣지로 그리고, 없으면 크롬으로 그린다. */
const BROWSERS = ['Microsoft/Edge/Application/msedge.exe', 'Google/Chrome/Application/chrome.exe'];
export function findBrowser(env = process.env) {
  const roots = [env['PROGRAMFILES(X86)'], env.PROGRAMFILES, env.LOCALAPPDATA].filter(Boolean);
  return BROWSERS.flatMap((path) => roots.map((root) => join(root, path))).find((file) => existsSync(file)) ?? null;
}

const isPng = (file) => { try { return readFileSync(file).subarray(1, 4).toString() === 'PNG'; } catch { return false; } };

/** 오래된 그림은 지운다. 글과 기록은 그대로 남는다. */
function dropOld(folder, now = Date.now()) {
  for (const name of readdirSync(folder).filter((n) => /^\d+\.png$/.test(n))) {
    if (now - statSync(join(folder, name)).mtimeMs > KEEP_DAYS * 86400000) rmSync(join(folder, name), { force: true });
  }
}

/** 창을 띄우지 않고 PNG로 그린다. 그리지 못하면 왜 그런지 담은 오류를 낸다. */
export async function drawCard(card, file, { browser = findBrowser(), run = promisify(execFile) } = {}) {
  if (!browser) throw new Error('그림을 그릴 엣지나 크롬이 없어요');
  const [folder, page] = [dirname(file), file.replace(/\.png$/, '.html')];
  mkdirSync(folder, { recursive: true });
  rmSync(file, { force: true });
  writeFileSync(page, cardHtml(card));
  try {
    await run(browser, [
      '--headless=new', `--user-data-dir=${join(folder, 'browser')}`, '--no-first-run', '--no-default-browser-check', '--disable-gpu', '--disable-extensions', '--disable-sync',
      '--disable-component-update', '--disable-background-networking', '--hide-scrollbars', '--force-device-scale-factor=1', `--window-size=${SIZE.width},${SIZE.height}`,
      '--virtual-time-budget=8000', `--screenshot=${file}`, pathToFileURL(page).href,
    ], { timeout: DRAW_LIMIT, windowsHide: true });
  } catch (cause) {
    throw new Error('그림을 그리다 멈췄어요', { cause });
  } finally {
    rmSync(page, { force: true });
  }
  if (!isPng(file)) throw new Error('그림이 만들어지지 않았어요');
  dropOld(folder);
}
