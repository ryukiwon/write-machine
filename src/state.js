// 대시보드가 한 번에 읽어 가는 지금 상태. 키와 토큰의 값은 넣지 않는다.
import { MOST_ACCOUNTS, accountNames, loadAccounts } from './accounts.js';
import { loadArtists } from './artists.js';
import { siteName } from './compose.js';
import { getSettings } from './db.js';
import { CATEGORIES } from './genres.js';
import { STEPS, closeStopped } from './pipeline.js';
import { loadHidden } from './pins.js';
import { local } from './platforms/connect.js';
import { PRICE, postUrl } from './platforms/x.js';
import { goodsSearch } from './products.js';
import { filledGroups, loadSecrets } from './secrets.js';
import { SITES } from './sources/sites.js';
import { fromKst, kst, stamp } from './time.js';
import { readUpcoming } from './upcoming.js';

const JUST_NOW = 10 * 60000;
const POSTS = 200;
const WANTS = 12;

/** 다시 시도하면 어떻게 되는지. 이미 보낸 글이 있으면 그 글을 이어서, 아니면 계정의 지금 방식으로 새로 올린다. */
export function retryPlan(post, account) {
  const resume = Boolean(post.main_id || post.send_key);
  return { resume, goesLive: (resume ? post.mode : account.mode) === 'live' };
}

/** X 공식 API로 올리는 계정이 한 달에 많아도 얼마를 쓰는지. 글마다 링크 댓글이 달린다고 본다. */
const PER_POST = PRICE.plain + PRICE.withLink;
const mostPosts = ({ times }, { extra, dailyMax }) => (extra ? Math.max(dailyMax, times.length) : times.length);

/** automation은 자동 게시가 켜져 있는지, clock은 Windows에 맡긴 시각들, signIn은 X 연결이 어디까지 됐는지 */
export function readState(db, { automation, clock, collecting, signIn, callback }) {
  closeStopped(db);
  const now = new Date();
  const settings = getSettings(db);
  const { extra, makeUp, dailyMax, sitesOff } = settings;
  const { date: today } = kst(now);
  const filled = filledGroups(loadSecrets());
  const artists = new Map(loadArtists(db).map((a) => [a.name, a]));
  const accounts = loadAccounts(db);
  const byId = new Map(accounts.map((a) => [a.id, a]));
  const names = accountNames(db);
  const { entries: plan, missed } = readUpcoming(db, { now, clock });
  // 방금 지난 시각은 지금 올리기 시작하는 중이라 못 올린 글로 세지 않는다.
  const late = (id) => (missed[id] ?? []).filter((slot) => now - fromKst(slot) > JUST_NOW).length;
  const count = (sql, ...args) => db.prepare(sql).get(...args).n;
  const covered = new Set(accounts.filter((a) => !a.resting).flatMap((a) => a.categories));
  const openings = db.prepare('SELECT * FROM openings WHERE open_at >= ? OR presale_at >= ? ORDER BY artist IS NULL, open_at').all(stamp(now), stamp(now));
  const linked = new Set(db.prepare('SELECT DISTINCT artist FROM links WHERE artist IS NOT NULL').all().map((l) => l.artist));
  const paid = accounts.filter((a) => a.via === 'api' && a.x && !a.resting);

  return {
    now: stamp(now),
    settings: { extra, makeUp, dailyMax },
    categoryNames: CATEGORIES,
    steps: STEPS,
    automation,
    accounts: accounts.map((a) => ({ ...a, missed: late(a.id), perMonth: PER_POST * mostPosts(a, settings) * 30 })),
    mostAccounts: MOST_ACCOUNTS,
    missed: accounts.reduce((sum, a) => sum + late(a.id), 0),
    sites: Object.entries(SITES).map(([id, { name, about, url }]) => ({
      id, name, about, url, on: !sitesOff.includes(id), ...settings.collect[id], upcoming: openings.filter((o) => o.site === name && !o.manual && covered.has(o.category)).length,
    })),
    collecting,
    connections: { kopis: filled.kopis, coupang: filled.coupang, toss: filled.toss, x: filled.x, callback, signIn, local: local?.view(accounts) ?? null },
    kopis: settings.collect.kopis ?? null,
    counts: {
      shows: count('SELECT COUNT(*) n FROM shows'),
      matched: count('SELECT COUNT(*) n FROM shows WHERE artist IS NOT NULL'),
      samples: count('SELECT COUNT(*) n FROM shows WHERE sample = 1'),
      links: count('SELECT COUNT(*) n FROM links'),
    },
    plan,
    hidden: loadHidden(db).filter((h) => byId.has(h.account)).map(({ id, account, headline, created_at: at }) => ({ id, account, headline, at: stamp(new Date(at)) })),
    wantLinks: [...new Set(plan.map((p) => p.post?.artist).filter(Boolean))]
      .filter((name) => !linked.has(name))
      .map((name) => ({ name, category: artists.get(name)?.category ?? null, search: goodsSearch(artists.get(name)) }))
      .filter((want) => want.search)
      .slice(0, WANTS),
    posts: db.prepare('SELECT * FROM posts ORDER BY updated_at DESC LIMIT ?').all(POSTS).map((p) => ({
      id: p.id, account: p.account, accountName: names[p.account] ?? '', slot: p.slot, mode: p.mode, status: p.status, headline: p.headline, category: p.category, error: p.error, reason: p.reason,
      main: p.main_text, reply: p.reply_text, steps: JSON.parse(p.steps), at: stamp(new Date(p.posted_at ?? p.updated_at)),
      url: p.mode === 'live' && p.main_id ? postUrl(p.main_id) : null,
      hasReply: Boolean(p.reply_id),
      canRetry: byId.has(p.account) && ['failed', 'reply_failed'].includes(p.status),
      ...(byId.has(p.account) && retryPlan(p, byId.get(p.account))),
    })),
    links: db.prepare('SELECT * FROM links ORDER BY artist IS NULL, artist, account IS NULL, account, id DESC').all(),
    openings: openings.map((o) => ({ ...o, site: siteName(o.site) })),
    shows: db.prepare('SELECT id, title, start_date, end_date, venue, artist, category, rank, sample FROM shows WHERE artist IS NOT NULL AND end_date >= ? ORDER BY start_date').all(today),
    unmatched: db.prepare('SELECT id, title, start_date, venue FROM shows WHERE artist IS NULL AND end_date >= ? ORDER BY start_date LIMIT 100').all(today),
    artistNames: [...artists.keys()],
    cost: {
      perPost: PER_POST,
      perMonth: paid.reduce((sum, a) => sum + PER_POST * mostPosts(a, settings) * 30, 0),
      spent: db.prepare('SELECT COALESCE(SUM(cost), 0) n FROM posts WHERE created_at >= ?').get(fromKst(`${today.slice(0, 7)}-01`).toISOString()).n,
    },
  };
}
