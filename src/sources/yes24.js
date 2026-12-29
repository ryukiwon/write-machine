// YES24 티켓 '티켓오픈' 공지. 제목·오픈 시각·공연 일시·장소 같은 사실만 읽고, 공지 글은 가져오지 않는다.
import { requestText } from '../http.js';
import { cleanTitle, linesOf, parseWhen, plain, readable, readShow } from './notice.js';

const BASE = 'https://ticket.yes24.com/New/Notice';
const PAGE = 100;

export function parseList(html) {
  const rows = [];
  for (const [, row] of html.matchAll(/<tr>([\s\S]*?)<\/tr>/g)) {
    const cells = [...row.matchAll(/<td>([\s\S]*?)<\/td>/g)].map((m) => m[1]);
    const id = /href="#id=(\d+)"/.exec(row)?.[1];
    if (!id || cells.length < 3 || plain(cells[0]) !== '티켓오픈') continue;
    const title = plain(cells[1].replace(/<em>\s*<span>[\s\S]*?<\/span>\s*<\/em>/, ''));
    const openAt = parseWhen(plain(cells[2].replace(/<a[\s\S]*$/, '')));
    if (!openAt) continue;
    rows.push({
      id: `yes24-${id}`,
      site: 'YES24',
      title: cleanTitle(title),
      openAt,
      presaleName: /presaleTit1='([^']*)'/.exec(cells[2])?.[1] || null,
      presaleAt: parseWhen(/presaleTime1='([^']*)'/.exec(cells[2])?.[1]),
      url: `${BASE}/NoticeMain.aspx#id=${id}`,
    });
  }
  return rows;
}

export function parseDetail(html) {
  const title = /<span class='noti-tit-tag01'>[^<]*<\/span>\s*<p>([\s\S]*?)<\/p>/.exec(html)?.[1];
  return {
    title: title ? cleanTitle(plain(title)) : null,
    ...readShow(linesOf(html.slice(Math.max(0, html.indexOf('noti-view-coment'))))),
  };
}

const post = (path, form) => requestText(`${BASE}/Ajax/${path}`, {
  method: 'POST',
  body: new URLSearchParams(form),
  label: 'YES24',
});

export async function listOpenings() {
  const html = await post('axList.aspx', { page: 1, size: PAGE, genre: '', province: '', order: 2, searchType: 'All', searchText: '' });
  return readable('YES24', parseList(html));
}

export async function getOpening({ id }) {
  return parseDetail(await post('axRead.aspx', { bId: id.replace('yes24-', ''), genre: '', province: '', order: 2 }));
}
