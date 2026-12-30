// 취소된 공연을 알아내려고 보는 연예·문화 뉴스. 언론사가 RSS와 검색 서비스용으로 공개한 목록에서 제목과 주소만 읽는다.
// 우리가 다루는 공연의 취소를 알리는 제목일 때만 그 기사를 열어 날짜와 장소를 확인한다. 기사 글은 저장하지도, 옮겨 적지도 않는다.
import { requestText, wait } from '../http.js';
import { kst } from '../time.js';
import { linesOf, plain } from './notice.js';

/** 자동으로 읽는 것을 막지 않는 곳만. name은 댓글에 출처로 적는 이름 */
export const FEEDS = [
  { name: '뉴시스', urls: ['https://www.newsis.com/RSS/entertain.xml', 'https://www.newsis.com/RSS/culture.xml'] },
  { name: '텐아시아', urls: ['https://www.tenasia.co.kr/sitemap/latest-article.xml'] },
  { name: '뉴스엔', urls: ['https://www.newsen.com/sitemap.xml'] },
];
export const pause = 500; // 요청 사이에 쉬는 시간

const inside = (block, tag) => new RegExp(`<${tag}>\\s*(?:<!\\[CDATA\\[)?([\\s\\S]*?)(?:\\]\\]>)?\\s*</${tag}>`).exec(block)?.[1] ?? '';

/** RSS와 뉴스 사이트맵을 함께 읽는다. RSS에는 기사 글(lines)이 들어 있기도 하다. */
export function parseFeed(xml) {
  return [...xml.matchAll(/<(item|url)>([\s\S]*?)<\/\1>/g)].map(([, , block]) => {
    const at = new Date(inside(block, 'news:publication_date') || inside(block, 'pubDate'));
    const text = inside(block, 'description');
    return {
      title: plain(inside(block, 'news:title') || inside(block, 'title')),
      url: plain(inside(block, 'link') || inside(block, 'loc')),
      written: Number.isNaN(at.getTime()) ? null : kst(at).date,
      ...(text && { lines: linesOf(text) }),
    };
  }).filter((row) => row.title && row.url && row.written);
}

/** 기사 글만 한 줄씩. 다른 기사로 가는 링크와 사진 설명, 저작권 표시 아래는 뺀다. */
export function parseArticle(html) {
  const from = html.search(/itemprop=["']articleBody["']/);
  if (from < 0) return [];
  const body = html.slice(html.indexOf('>', from) + 1).replace(/<!--[\s\S]*?-->|<(script|style|figure|a)\b[\s\S]*?<\/\1>/g, ' ');
  const lines = linesOf(body.slice(0, 20000));
  const end = lines.findIndex((line) => /무단\s*전재|재배포\s*금지/.test(line));
  return end < 0 ? lines : lines.slice(0, end);
}

/** 최근 하루에서 나흘 사이의 기사 제목. 한 곳이 안 받아져도 나머지는 읽는다. missed는 받지 못한 곳 */
export async function listNews({ feeds = FEEDS, get = requestText, rest = pause } = {}) {
  const rows = [];
  const missed = [];
  let trouble = null;
  for (const { name, urls } of feeds) {
    try {
      for (const url of urls) {
        rows.push(...parseFeed(await get(url, { label: name })).map((row) => ({ ...row, source: `${name} 보도` })));
        await wait(rest);
      }
    } catch (error) {
      if (error.name !== 'RemoteError') throw error;
      trouble = error;
      missed.push(name);
    }
  }
  if (!rows.length) throw trouble ?? new Error('뉴스 목록에서 기사를 하나도 읽지 못했어요.');
  return { rows, missed };
}

export const readNews = async ({ url }) => parseArticle(await requestText(url, { label: '뉴스' }));
