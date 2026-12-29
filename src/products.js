// 댓글에 달 상품 링크. 직접 등록한 링크가 기본이고, 쿠팡 API 키가 있으면 빈자리를 자동으로 채운다.
import { getSettings, saveSettings } from './db.js';
import { UserError } from './errors.js';
import { GENRES } from './genres.js';
import { searchCoupang } from './shops/coupang.js';
import { hoursSince, kst } from './time.js';

const PER_REPLY = 3;
const REFRESH_DAYS = 14;
const GENERIC_GOAL = 4;

// 아티스트 전용 상품을 찾는 말(genres.js의 goods)마다 받아들일 상품 이름. 비공식 굿즈는 넣지 않는다.
const ACCEPT = {
  '공식 응원봉': (name) => /공식|정품|official/i.test(name) && /응원봉|굿즈|슬로건|포토카드|키링|파우치|앨범/.test(name),
  앨범: (name) => /앨범|음반|정규|\d집|\bCD\b|\bLP\b/i.test(name) && !/굿즈|포토카드|비공식|액자|케이스/.test(name),
};
const GENERIC = [
  { keyword: '콘서트 망원경', must: /망원경|쌍안경/ },
  { keyword: '응원봉 건전지 AAA', must: /건전지/ },
  { keyword: '휴대용 보조배터리', must: /보조\s?배터리/ },
  { keyword: '휴대용 접이식 방석', must: /방석/ },
  { keyword: '손난로 핫팩', must: /핫팩|손난로/, months: [11, 12, 1, 2] },
  { keyword: '휴대용 선풍기', must: /선풍기/, months: [6, 7, 8, 9] },
];

/** 내 제휴 링크면 어느 곳의 링크인지 알려 준다. */
export function platformOf(url) {
  let link;
  try { link = new URL(url); } catch { return null; }
  const { hostname, pathname, searchParams } = link;
  if (hostname === 'link.coupang.com' || hostname === 'coupa.ng') return 'coupang';
  if (hostname === 'toss.im' || hostname.endsWith('.toss.im')) return 'toss';
  if (hostname === 'toss.shopping' && (pathname.startsWith('/_m/') || searchParams.get('referrer') === 'affiliate')) return 'toss';
  return null;
}

/** 수수료가 쌓이지 않는 일반 상품 주소면, 어느 곳의 무슨 상품인지 알려 준다. */
function productOf(url) {
  const { hostname, pathname, searchParams } = new URL(url);
  if (/^(www\.|m\.)?coupang\.com$/.test(hostname)) {
    const id = /^\/v[pm]\/products\/(\d+)/.exec(pathname)?.[1];
    // 고른 옵션은 남기고, 검색이나 광고에서 따라온 값은 뗀다.
    const option = new URLSearchParams([...searchParams].filter(([name]) => name === 'itemId' || name === 'vendorItemId'));
    return { shop: 'coupang', product: id && `https://www.coupang.com/vp/products/${id}${option.size ? `?${option}` : ''}` };
  }
  if (hostname === 'toss.shopping') return { shop: 'toss', product: Number(/^\/t\/(\d+)/.exec(pathname)?.[1]) };
  return null;
}

const PLAIN = {
  coupang: '일반 쿠팡 주소로는 수수료가 쌓이지 않아요. 쿠팡 파트너스에서 만든 링크를 넣거나, 설정에서 쿠팡을 연결해 주세요. 연결하면 내 링크로 바꿔서 등록해요.',
  toss: '일반 토스쇼핑 주소로는 수수료가 쌓이지 않아요. 토스 쉐어링크로 만든 링크를 넣거나, 설정에서 토스를 연결해 주세요. 연결하면 내 링크로 바꿔서 등록해요.',
};

/**
 * 붙여 넣은 글에서 주소를 찾아 내 제휴 링크로 돌려준다. 토스에서 복사하면 광고 문구와 상품 이름이 함께 온다.
 * 일반 상품 주소는 make에 있는 곳에서만 바꾼다. 쿠팡에는 상품 주소를, 토스에는 상품 번호를 넘긴다.
 */
export async function toMyLink(text, make = {}) {
  const url = /https?:\/\/[\w\-.~:/?#[\]@!$&'()*+,;=%]+/.exec(String(text ?? ''))?.[0];
  if (!url) throw new UserError('https://로 시작하는 상품 주소나 내 링크를 넣어 주세요.');
  const platform = platformOf(url);
  if (platform) return { url, platform };
  const found = productOf(url);
  if (!found) throw new UserError('쿠팡이나 토스쇼핑 링크만 등록할 수 있어요.');
  const { shop, product } = found;
  if (!product) throw new UserError('상품 하나를 연 화면의 주소가 아니에요. 상품을 눌러서 연 다음 그 주소를 넣어 주세요.');
  if (!make[shop]) throw new UserError(PLAIN[shop]);
  return { url: await make[shop](product), platform: shop };
}

/** account를 비우면 모든 계정이 함께 쓴다. */
export function addLink(db, { name, url, artist, account = null, platform = platformOf(url) }, now = new Date()) {
  const cleanName = String(name ?? '').trim();
  if (!cleanName) throw new UserError('상품 이름을 적어 주세요.');
  if (!platform) throw new UserError('내 제휴 링크가 아니에요.');
  if (db.prepare('SELECT 1 FROM links WHERE url = ?').get(url)) throw new UserError('이미 등록한 링크예요.');
  db.prepare('INSERT INTO links (name, url, platform, artist, account, created_at) VALUES (?, ?, ?, ?, ?, ?)')
    .run(cleanName, url, platform, artist || null, account, now.toISOString());
}

/** 아티스트 전용 상품을 먼저, 그다음 이 계정에만 쓰는 상품, 남는 자리는 가장 오래 안 쓴 공용 상품으로 채운다. 광고 문구가 달라서 한 댓글에는 한 곳의 링크만 쓴다. */
export function pickLinks(db, artist, account) {
  const rows = db.prepare(`SELECT * FROM links WHERE (artist IS NULL OR artist = ?) AND (account IS NULL OR account = ?)
    ORDER BY artist IS NULL, account IS NULL, COALESCE(last_used_at, ''), id`).all(artist ?? '', account);
  if (!rows.length) return { platform: null, links: [] };
  const platforms = [...new Set(rows.map((r) => r.platform))].map((platform) => {
    const mine = rows.filter((r) => r.platform === platform);
    const lastUsed = mine.map((r) => r.last_used_at ?? '').sort().at(-1);
    return { platform, mine, own: mine.filter((r) => r.artist).length, ours: mine.filter((r) => r.account).length, lastUsed };
  });
  platforms.sort((a, b) => b.own - a.own || b.ours - a.ours || a.lastUsed.localeCompare(b.lastUsed) || b.mine.length - a.mine.length);
  const best = platforms[0];
  return { platform: best.platform, links: best.mine.slice(0, PER_REPLY) };
}

export function markUsed(db, ids, now) {
  const put = db.prepare('UPDATE links SET last_used_at = ?, use_count = use_count + 1 WHERE id = ?');
  for (const id of ids) put.run(now.toISOString(), id);
}

/** 키를 저장하기 전에 한 번 찾아 봐서 맞는 키인지 확인한다. */
export const checkCoupang = (db, keys, options) => searchCoupang(db, GENERIC[0].keyword, { keys, ...options });

/** 이 아티스트의 전용 상품을 찾을 때 쓰는 검색어. 행사처럼 전용 상품이 없으면 null */
export function goodsSearch(artist) {
  const goods = GENRES[artist?.category]?.goods;
  return goods ? `${artist.searchName} ${goods}` : null;
}

/** 쿠팡에서 아티스트 전용 상품과 공용 준비물을 찾아 링크 목록에 더한다. */
export async function fillFromCoupang(db, { artist, keys, now = new Date(), base }) {
  const searched = getSettings(db).coupangSearched ?? {};
  const due = (key) => hoursSince(searched[key], now) > REFRESH_DAYS * 24;
  const save = (product, owner) => db.prepare(`INSERT OR IGNORE INTO links (name, url, platform, artist, source, created_at)
    VALUES (?, ?, 'coupang', ?, 'coupang', ?)`).run(product.productName, product.productUrl, owner, now.toISOString()).changes;
  const run = async (key, keyword, accept, owner, limit) => {
    const found = (await searchCoupang(db, keyword, { keys, now, base })).filter((p) => accept(p.productName));
    db.prepare("DELETE FROM links WHERE source = 'coupang' AND created_at < ?")
      .run(new Date(now.getTime() - REFRESH_DAYS * 24 * 3600000).toISOString());
    searched[key] = now.toISOString();
    saveSettings(db, { coupangSearched: searched });
    return found.slice(0, limit).reduce((sum, p) => sum + Number(save(p, owner)), 0);
  };

  let added = 0;
  const keyword = goodsSearch(artist);
  if (keyword && due(artist.name)) {
    const accept = ACCEPT[GENRES[artist.category].goods];
    const mine = (name) => accept(name) && artist.aliases.some((a) => a.find.test(name));
    added += await run(artist.name, keyword, mine, artist.name, 2);
  }
  const month = Number(kst(now).date.slice(5, 7));
  const have = db.prepare("SELECT COUNT(*) n FROM links WHERE artist IS NULL AND platform = 'coupang'").get().n;
  const next = GENERIC.filter((g) => (!g.months || g.months.includes(month)) && due(g.keyword));
  for (const goods of next.slice(0, Math.min(2, Math.max(0, GENERIC_GOAL - have)))) {
    added += await run(goods.keyword, goods.keyword, (name) => goods.must.test(name), null, 1);
  }
  return added;
}
