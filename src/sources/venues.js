// 공연장과 제작사가 직접 올리는 티켓 오픈 공지. 자동으로 읽는 것을 막지 않는 곳만, 날짜와 장소 같은 사실만 읽는다.
// 같은 목록에 공연 취소나 연기를 알리는 공지(call)가 있으면 제목만 함께 넘긴다. 어느 공연의 이야기인지는 cancel.js가 가린다.
import { callOf } from '../cancel.js';
import { requestText } from '../http.js';
import { squeeze } from '../text.js';
import { addDays, dayRange, kst, toYmd } from '../time.js';
import { cleanTitle, linesOf, parseShortDates, parseShowDates, parseWhen, plain, readable, readOpenTimes, readShow } from './notice.js';

const NOTICE_DAYS = 30; // 오픈 시각이 본문에만 있는 곳은 최근에 올린 공지만 열어 본다.
const KIDS = /아시테지|어린이|가족극|키즈/;
const isCall = (title) => callOf(title) !== null && !KIDS.test(title);
const isRecent = (written) => written >= addDays(kst().date, -NOTICE_DAYS);

// ── 세종문화회관 ──
const SEJONG = 'https://www.sejongpac.or.kr/portal/bbs/B0000049';

export function parseSejongList(html) {
  return [...html.matchAll(/<a href="[^"]*nttId=(\d+)[^"]*">([\s\S]*?)<\/a>\s*<\/td>\s*<td[^>]*>([^<]*)<\/td>\s*<td[^>]*>([^<]*)<\/td>/g)].map(([, id, title, day, when]) => ({
    id: `sejong-${id}`,
    site: '세종문화회관',
    title: cleanTitle(plain(title)),
    openAt: parseWhen(when),
    written: toYmd(day),
    url: `${SEJONG}/view.do?nttId=${id}&menuNo=200440`,
  })).filter((row) => row.openAt);
}

export const parseSejongDetail = (html, near) => readShow(linesOf(html.slice(html.indexOf('티켓오픈회차'))), near);

export const sejong = {
  listOpenings: async () => readable('세종문화회관', parseSejongList(await requestText(`${SEJONG}/list.do?menuNo=200440`, { label: '세종문화회관' }))),
  getOpening: async ({ url, written: near }) => parseSejongDetail(await requestText(url, { label: '세종문화회관' }), near),
};

// ── 예술의전당 ──
const SAC = 'https://www.sac.or.kr/site/main/show';
const SAC_FIELDS = { 클래식: 'classic', 오페라: 'classic', 뮤지컬: 'musical', 연극: 'play' }; // 전시와 무용은 다루지 않는다.

/** 목록에는 여는 날만 있다. 유료회원이 먼저 사고 하루 뒤에 일반회원이 사는 곳이라 지난 며칠 것도 본다. */
export function parseSacList(text, today) {
  return readable('예술의전당', JSON.parse(text).paging?.result)
    .filter((r) => SAC_FIELDS[r.CATEGORY_SECONDARY_NAME] && r.TICKET_OPEN_DATE >= addDays(today, -3))
    .map((r) => ({
      id: `sac-${r.SN}`,
      site: '예술의전당',
      title: plain(r.PROGRAM_SUBJECT),
      field: SAC_FIELDS[r.CATEGORY_SECONDARY_NAME],
      written: r.TICKET_OPEN_DATE,
      showWhen: dayRange(toYmd(r.BEGIN_DATE), toYmd(r.END_DATE)),
      venue: `예술의전당 ${plain(r.PLACE_NAME)}`,
      url: `${SAC}/show_view?SN=${r.SN}`,
    }));
}

export function parseSacDetail(html, written) {
  const from = html.indexOf('티켓오픈공지</span>');
  return readOpenTimes(from < 0 ? [] : linesOf(html.slice(from, html.indexOf('</dl>', from))), written);
}

export const sac = {
  async listOpenings() {
    const query = new URLSearchParams({ cp: 1, pageSize: 30, PAGE_SIZE: 30, ticketOpenFlag: 'Y', sv: '', sortOrder: 'B.TICKET_OPEN_DATE', sortDirection: 'DESC' });
    return parseSacList(await requestText(`${SAC}/dataTicketList?${query}`, { label: '예술의전당' }), kst().date);
  },
  getOpening: async ({ url, written }) => parseSacDetail(await requestText(url, { label: '예술의전당' }), written),
};

// ── 세종예술의전당 ──
const SJAC = 'https://www.sjac.or.kr/base';

/** 목록에는 여는 날만, 공연 안내에는 여는 시각까지 있다. */
export function parseSjacList(html) {
  const rows = html.split('<tr').map((row) => ({
    id: /performanceNo=(\d+)/.exec(row)?.[1],
    title: /title="([^"]*?)\s*상세페이지/.exec(row)?.[1],
    day: /티켓오픈일<\/span>\s*([\d.]+)/.exec(row)?.[1],
  })).filter((row) => row.id && row.title && row.day);
  return readable('세종예술의전당', rows).filter((row) => !KIDS.test(row.title)).map(({ id, title, day }) => ({
    id: `sjac-${id}`, site: '세종예술의전당', title: plain(title), written: toYmd(day), venue: '세종예술의전당', url: `${SJAC}/nrr/performance/read?performanceNo=${id}`,
  }));
}

export function parseSjacDetail(html, near) {
  const lines = linesOf(html.slice(Math.max(0, html.indexOf('"show-view"'))));
  const dates = parseShowDates(lines.find((line) => /^기간\s/.test(line)) ?? '');
  return { ...readOpenTimes(lines, near), showWhen: dates && dayRange(dates.start, dates.end) };
}

export const sjac = {
  listOpenings: async () => parseSjacList(await requestText(`${SJAC}/board/list?boardManagementNo=38&menuLevel=2&menuNo=223`, { label: '세종예술의전당' }))
    .filter((row) => row.written >= addDays(kst().date, -3)),
  getOpening: async ({ url, written: near }) => parseSjacDetail(await requestText(url, { label: '세종예술의전당' }), near),
};

// ── 같은 예매 시스템을 쓰는 아르코·대학로예술극장, LG아트센터, 부산콘서트홀. 화면 안에 적힌 자료를 읽는다. ──
export function pageData(html, key) {
  for (const [, text] of html.matchAll(/data:\s*(\{"[\s\S]*?\})\s*,\s*\n/g)) {
    try {
      const data = JSON.parse(text);
      if (data[key]) return data[key];
    } catch { /* 다른 자료 */ }
  }
  return null;
}

const articles = (site, html) => readable(site, pageData(html, 'ArticleTitles'));
const inside = (title, find) => find.exec(title)?.[1] ?? title;
const written = (article) => toYmd(article.CreateDate);
const readArticle = async (label, { url, written: near }) => {
  const article = pageData(await requestText(url, { label }), 'Article');
  const lines = linesOf(article?.Contents ?? '');
  return { lines, ...readOpenTimes(lines, near) };
};

const ARKO = 'https://theater.arko.or.kr/Product/OpenNotice';
const ARKO_FIELDS = { 연극: 'play', 음악: 'music' };

/** '즐거운 생활 ＜살아가기에 알맞은 서식지＞ - 2026년 창작산실 올해의신작 연극 예매 오픈 안내' -> '연극 <살아가기에 알맞은 서식지>' */
export function parseArkoList(html) {
  return articles('아르코·대학로예술극장', html).filter((a) => ARKO_FIELDS[a.GenreName] && !KIDS.test(a.Title)).map((a) => {
    const name = inside(cleanTitle(a.Title.normalize('NFKC')), /<\s*(.+?)\s*>/);
    return {
      id: `arko-${a.ArticleID}`,
      site: '아르코·대학로예술극장',
      title: a.GenreName === '연극' ? `연극 <${name}>` : name,
      openAt: parseWhen(a.PerformanceOpenTime),
      written: written(a),
      url: `${ARKO}/${a.ArticleID}`,
    };
  }).filter((row) => row.openAt);
}

export const arko = {
  listOpenings: async () => parseArkoList(await requestText(ARKO, { label: '아르코·대학로예술극장' })),
  // 목록에는 먼저 여는 시각 하나만 있어서, 본문에서 선예매와 일반예매를 나눠 읽는다.
  async getOpening(row) {
    const { lines, ...times } = await readArticle('아르코·대학로예술극장', row);
    return { ...(times.openAt && times), ...readShow(lines, row.written) };
  },
};

const LG = 'https://www.lgart.com/community/ko/notice';
const BUSAN = 'https://classicbusan.busan.go.kr/community/notice';
const ticketNotices = (site, html) => articles(site, html).filter((a) => a.CategoryName === '티켓' && /오픈/.test(a.Title) && !isCall(a.Title) && !KIDS.test(a.Title));
const callNotices = (site, url, html) => articles(site, html).filter((a) => isCall(a.Title))
  .map((a) => ({ call: true, title: squeeze(a.Title), written: written(a), url: `${url}/${a.ArticleID}`, venue: site }));

export function parseLgList(html) {
  const openings = ticketNotices('LG아트센터', html).map((a) => ({
    id: `lgart-${a.ArticleID}`, site: 'LG아트센터', title: cleanTitle(a.Title), written: written(a), url: `${LG}/${a.ArticleID}`,
  }));
  return [...openings, ...callNotices('LG아트센터', LG, html)];
}

export const lgart = {
  listOpenings: async () => parseLgList(await requestText(LG, { label: 'LG아트센터' })).filter((row) => isRecent(row.written)),
  async getOpening(row) {
    const { lines, ...times } = await readArticle('LG아트센터', row);
    return { ...times, ...readShow(lines, row.written) };
  },
};

/** '2027년 1월 기획 공연 -"김선욱 베토벤 피아노 소나타 리사이틀" 티켓 오픈 공지'에서 공연 이름만 */
export function parseBusanList(html) {
  const openings = ticketNotices('부산콘서트홀', html).map((a) => {
    const title = cleanTitle(a.Title.normalize('NFKC'));
    const name = squeeze(inside(inside(title, /\[(.+)\]/), /^[^"]*-\s*"(.+)"/));
    return {
      id: `busan-${a.ArticleID}`,
      site: '부산콘서트홀',
      title: /추가\s*좌석/.test(title) ? `${name} 추가 좌석` : name,
      field: 'classic',
      written: written(a),
      venue: '부산콘서트홀',
      url: `${BUSAN}/${a.ArticleID}`,
    };
  });
  return [...openings, ...callNotices('부산콘서트홀', BUSAN, html)];
}

/** '■ 오픈공연' 아래에 적힌 공연 날짜. 여러 공연을 한꺼번에 열면 적지 않는다. */
export function busanShowDay(lines, near) {
  const from = lines.findIndex((line) => /오픈\s*공연/.test(line));
  if (from < 0) return null;
  const rest = lines.slice(from + 1);
  const stop = rest.findIndex((line) => line.startsWith('■'));
  const days = [...new Set(rest.slice(0, stop < 0 ? 6 : stop).map((line) => parseWhen(line, near)?.slice(0, 10)).filter(Boolean))];
  return days.length === 1 ? dayRange(days[0]) : null;
}

export const busan = {
  listOpenings: async () => parseBusanList(await requestText(BUSAN, { label: '부산콘서트홀' })).filter((row) => isRecent(row.written)),
  async getOpening(row) {
    const { lines, ...times } = await readArticle('부산콘서트홀', row);
    return { ...times, showWhen: busanShowDay(lines, row.written) };
  },
};

// ── 클럽발코니 ──
const BALCONY = 'https://www.clubbalcony.com/board/?db=gallery_2';

/** 클래식 공연을 파는 곳이다. 목록에 여는 시각까지 적혀 있다. */
export function parseBalconyList(html) {
  const rows = html.split('class="subject"').slice(1).map((row) => ({
    id: /'(\d+)'\);">/.exec(row)?.[1],
    title: plain(/<a[^>]*>([\s\S]*?)<\/a>/.exec(row)?.[1] ?? ''),
    written: /class="date">([\d-]+)/.exec(row)?.[1],
    text: /class="main_cont">([\s\S]*?)<\/p>/.exec(row)?.[1] ?? '',
  })).filter((row) => row.id && row.title && row.written);
  return readable('클럽발코니', rows).filter(({ title }) => isCall(title) || (/티켓\s*오픈/.test(title) && !KIDS.test(title))).map(({ id, title, written, text }) => {
    const url = `${BALCONY}&no=${id}&mari_mode=view@view`;
    if (isCall(title)) return { call: true, title, written, url };
    const times = readOpenTimes(linesOf(text), written);
    return { id: `balcony-${id}`, site: '클럽발코니', title: cleanTitle(title), field: 'classic', written, url, ...(times.openAt && times) };
  });
}

/** 본문에는 제목 다음에 '· 날짜'가 한 줄이나 여러 줄, 그다음에 '· 장소'가 나온다. */
export function parseBalconyDetail(html, near) {
  const lines = linesOf(html.slice(Math.max(0, html.indexOf('id="boardcnt"'))).replace(/<!--[\s\S]*?-->/g, ''));
  const isDay = (line) => line.startsWith('·') && parseShortDates(line, near);
  const from = lines.findIndex(isDay);
  if (from < 0) return {};
  const rest = lines.slice(from).findIndex((line) => !isDay(line));
  const dates = parseShortDates(lines.slice(from, from + rest).join(' '), near);
  const [next] = lines.slice(from + rest);
  return { showWhen: dayRange(dates.start, dates.end), venue: next.startsWith('·') && !/\d\s*만?\s*원/.test(next) ? next.slice(1).trim() : null };
}

export const balcony = {
  listOpenings: async () => parseBalconyList(await requestText(`${BALCONY}&cate=20`, { label: '클럽발코니' })).filter((row) => row.openAt || isRecent(row.written)),
  getOpening: async ({ url, written: near }) => parseBalconyDetail(await requestText(url, { label: '클럽발코니' }), near),
};

// ── 신시컴퍼니 ──
const SEENSEE = 'https://www.iseensee.com/Home/Community/Notice.aspx';

export function parseSeenseeList(html) {
  return readable('신시컴퍼니', [...html.matchAll(/IdArticle=(\d+)'>([\s\S]*?)<\/a>\s*<\/span>\s*<\/td>\s*<td>([\d.]+)<\/td>/g)])
    .map(([, id, title, day]) => ({ id: `seensee-${id}`, title: plain(title), written: toYmd(day), url: `${SEENSEE}?mode=v&IdArticle=${id}` }))
    .filter((row) => isCall(row.title) || (/티켓\s*오픈/.test(row.title) && !KIDS.test(row.title)))
    .map((row) => (isCall(row.title) ? { call: true, title: row.title, written: row.written, url: row.url } : { ...row, site: '신시컴퍼니', title: cleanTitle(row.title) }));
}

export function parseSeenseeDetail(html, near) {
  const lines = linesOf(html.slice(html.indexOf('viewInfo')));
  return { ...readOpenTimes(lines, near), ...readShow(lines, near) };
}

export const seensee = {
  listOpenings: async () => parseSeenseeList(await requestText(SEENSEE, { label: '신시컴퍼니' })).filter((row) => isRecent(row.written)),
  getOpening: async ({ url, written: near }) => parseSeenseeDetail(await requestText(url, { label: '신시컴퍼니' }), near),
};
