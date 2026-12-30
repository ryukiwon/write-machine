// 대시보드가 한 번에 읽어 가는 지금 상태. 키와 토큰의 값은 넣지 않는다.
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { MOST_ACCOUNTS, accountNames, loadAccounts } from './accounts.js';
import { loadArtists } from './artists.js';
import { CARDS } from './card.js';
import { CHANNELS, isFresh } from './channels.js';
import { loadAnswers, readDoubts } from './checks.js';
import { siteName } from './compose.js';
import { getSettings } from './db.js';
import { CATEGORIES } from './genres.js';
import { STEPS, closeStopped } from './pipeline.js';
import { loadHidden } from './pins.js';
import { local } from './platforms/connect.js';
import { BACK } from './platforms/threads.js';
import { PRICE, postUrl } from './platforms/x.js';
import { goodsSearch } from './products.js';
import { filledGroups, loadSecrets } from './secrets.js';
import { PLACES } from './sources/sites.js';
import { dayRange, fromKst, kst, stamp } from './time.js';
import { readUpcoming } from './upcoming.js';
import { tidyVenue } from './venues.js';

const JUST_NOW = 10 * 60000;
const POSTS = 200;
const WANTS = 12;
const CHANGES = 50;
const ANSWERS = 50;
const KOPIS_PAGE = 'https://kopis.or.kr/por/db/pblprfr/pblprfrView.do?menuId=MNU_00020&mt20Id=';

/** 다시 시도하면 어떻게 되는지. 이미 올린 글이면 이어서(resume), 올라갔는지 모르면 확인부터(unsure), 아니면 계정의 지금 방식으로 새로 올린다. */
export function retryPlan(post, account) {
  const sent = Object.values(CHANNELS).map(({ read }) => read(post));
  const resume = sent.some(({ main }) => main);
  const unsure = !resume && sent.some(({ key }) => key);
  return { resume, unsure, goesLive: (resume || unsure ? post.mode : account.mode) === 'live' };
}

/** 기록에 보일 것 가운데 올라간 곳에 따라 달라지는 것. partly는 연결한 곳 가운데 한 곳에만 올라간 글 */
function sentView(post, steps, now) {
  const [x, threads] = [CHANNELS.x, CHANNELS.threads].map(({ read }) => read(post));
  const partly = post.status === 'reply_failed' && steps.some(({ id, state }) => id === 'post' && state === 'failed');
  return {
    partly,
    canRetry: post.status === 'failed' || (post.status === 'reply_failed' && (!partly || isFresh(post, kst(now).date))),
    hasReply: Boolean(x.reply || threads.reply),
    links: post.mode === 'live' ? [x.main && { name: 'X', url: postUrl(x.main) }, threads.link && { name: 'Threads', url: threads.link }].filter(Boolean) : [],
    // 바로잡는 댓글은 올라간 곳마다 하나씩 달지만, 화면에는 한 번만 보여 준다.
    fixes: [...Map.groupBy(JSON.parse(post.fixes), ({ at, text }) => `${at} ${text}`).values()].map((same) => ({
      text: same[0].text, at: same[0].at, sent: same.every((f) => f.id), late: same[0].until <= stamp(now), error: same.find((f) => !f.id && f.error)?.error ?? null,
    })),
  };
}

/** X 공식 API로 올리는 계정이 한 달에 많아도 얼마를 쓰는지. 글마다 링크 댓글이 달린다고 본다. */
const perPost = ({ pictures }) => PRICE.plain + PRICE.withLink + (pictures ? PRICE.picture : 0);
const mostPosts = ({ times }, { extra, dailyMax }) => (extra ? Math.max(dailyMax, times.length) : times.length);

/**
 * 확인 필요 화면에 보일 것. names는 계정 번호마다의 이름, covers는 지금 올리는 장르인지 보는 함수
 * doubtOf는 공연이나 티켓을 글에 쓰지 않는 까닭: 'cancelled'(취소됐거나 미뤄졌다) | 'checking'(KOPIS에 없어서 다시 확인한다) | 'waiting'(대답을 기다린다) | 'answered'(대답한 대로 뺐다) | null
 */
function readChecks(db, { names, covers }) {
  const answers = loadAnswers(db);
  const { questions, stopped, off, ask } = readDoubts(db, answers);
  const showView = (s) => ({ title: s.title, when: dayRange(s.start_date, s.end_date), venue: tidyVenue(s.venue), players: s.players, organizer: s.organizer, url: `${KOPIS_PAGE}${s.id}` });
  const openingView = (o) => ({ title: o.title, when: o.show_when, venue: o.venue, opensAt: o.open_at, site: siteName(o.site), url: o.url });
  const rowView = (row) => (row.start_date ? { show: showView(row) } : { opening: openingView(row) });
  const sameName = db.prepare('SELECT * FROM shows WHERE artist = ? AND id <> ? ORDER BY start_date LIMIT 3');
  const toldIn = db.prepare("SELECT account, slot, json_extract(told.value, '$.said') said FROM posts, json_each(posts.facts) told WHERE json_extract(told.value, '$.id') = ? ORDER BY posts.id DESC");
  /** 취소됐을 수 있는 공연의 근거와, 그 공연을 알린 글. said는 그 글에 댓글로 알렸는지 */
  const cancelView = ({ item, how, source, title, url, written, row }) => ({
    how, source, title, url, written, posts: toldIn.all(item).map((p) => ({ account: names[p.account] ?? '', slot: p.slot, said: Boolean(p.said) })), others: sameName.all(row.artist, item).map(showView),
  });
  const asked = questions.filter(({ show, opening }) => covers((show ?? opening).category)).map(({ show, opening, cancel, ...q }) => ({
    ...q, artist: (show ?? opening).artist, ...(show && rowView(show)), ...(opening && rowView(opening)), ...(cancel && { cancel: cancelView(cancel) }),
  }));
  const waiting = new Set([...questions.flatMap(({ show, opening }) => [show?.id, opening?.id]), ...ask.keys()]);
  const doubtOf = ({ id }) => {
    if (off.has(id)) return 'cancelled';
    if (ask.get(id)?.how === 'gone') return 'checking';
    return waiting.has(id) ? 'waiting' : stopped.has(id) ? 'answered' : null;
  };
  const cancelled = [...off.values()].filter(({ row, show }) => !show && covers(row.category));
  const listed = new Set([...asked, ...cancelled.map(({ item }) => ({ key: `gone:${item}` }))].map((q) => q.key));
  const changes = db.prepare('SELECT * FROM changes ORDER BY id DESC LIMIT ?').all(CHANGES).filter((c) => covers(c.category));
  return {
    doubtOf,
    checks: {
      questions: asked,
      cancelled: cancelled.map((cancel) => ({ key: `gone:${cancel.item}`, artist: cancel.row.artist, ...rowView(cancel.row), cancel: cancelView(cancel) })),
      changes: [...Map.groupBy(changes, (c) => `${c.show} ${c.at}`).values()].map((rows) => ({
        title: rows[0].title, category: rows[0].category, at: stamp(new Date(rows[0].at)), url: `${KOPIS_PAGE}${rows[0].show}`,
        facts: rows.map((c) => ({ fact: c.fact, from: c.old_value, to: c.new_value })).reverse(),
      })),
      answered: answers.filter((a) => !listed.has(a.key)).slice(0, ANSWERS)
        .map(({ key, answer, about, at }) => ({ key, answer, kind: about.kind, how: about.how, title: about.title, artist: about.artist, site: about.site && siteName(about.site), at: stamp(new Date(at)) })),
    },
  };
}

/** automation은 자동 게시가 켜져 있는지, clock은 Windows에 맡긴 시각들, signIn은 X 연결이 어디까지 됐는지 */
export function readState(db, { automation, clock, collecting, signIn, callback }) {
  closeStopped(db);
  const now = new Date();
  const settings = getSettings(db);
  const { extra, makeUp, dailyMax, talk, pictures, sitesOff } = settings;
  const { date: today } = kst(now);
  const secrets = loadSecrets();
  const filled = filledGroups(secrets);
  const artists = new Map(loadArtists(db).map((a) => [a.name, a]));
  const accounts = loadAccounts(db);
  const byId = new Map(accounts.map((a) => [a.id, a]));
  const names = accountNames(db);
  const { entries: plan, missed } = readUpcoming(db, { now, clock });
  // 방금 지난 시각은 지금 올리기 시작하는 중이라 못 올린 글로 세지 않는다.
  const late = (id) => (missed[id] ?? []).filter((slot) => now - fromKst(slot) > JUST_NOW).length;
  const count = (sql, ...args) => db.prepare(sql).get(...args).n;
  const covered = new Set(accounts.filter((a) => !a.resting).flatMap((a) => a.categories));
  const { checks, doubtOf } = readChecks(db, { names, covers: (category) => covered.has(category) });
  const openings = db.prepare('SELECT * FROM openings WHERE open_at >= ? OR presale_at >= ? ORDER BY artist IS NULL, open_at').all(stamp(now), stamp(now));
  const linked = new Set(db.prepare('SELECT DISTINCT artist FROM links WHERE artist IS NOT NULL').all().map((l) => l.artist));
  const paid = accounts.filter((a) => a.via === 'api' && a.x && !a.resting);

  return {
    now: stamp(now),
    settings: { extra, makeUp, dailyMax, talk, pictures },
    categoryNames: CATEGORIES,
    steps: STEPS,
    automation,
    accounts: accounts.map((a) => ({ ...a, missed: late(a.id), perMonth: perPost(settings) * mostPosts(a, settings) * 30 })),
    mostAccounts: MOST_ACCOUNTS,
    missed: accounts.reduce((sum, a) => sum + late(a.id), 0),
    sites: Object.entries(PLACES).map(([id, { name, about, url }]) => ({
      id, name, about, url, on: !sitesOff.includes(id), ...settings.collect[id], upcoming: openings.filter((o) => o.site === name && !o.manual && covered.has(o.category)).length,
    })),
    collecting,
    connections: { kopis: filled.kopis, coupang: filled.coupang, toss: filled.toss, x: filled.x, callback, threads: filled.threads, threadsBack: secrets.threadsBack ?? BACK, storage: filled.storage, signIn, local: local?.view(accounts) ?? null },
    kopis: settings.collect.kopis ?? null,
    counts: {
      shows: count('SELECT COUNT(*) n FROM shows'),
      matched: count('SELECT COUNT(*) n FROM shows WHERE artist IS NOT NULL'),
      samples: count('SELECT COUNT(*) n FROM shows WHERE sample = 1'),
      links: count('SELECT COUNT(*) n FROM links'),
    },
    checks,
    plan,
    hidden: loadHidden(db).filter((h) => byId.has(h.account)).map(({ id, account, headline, created_at: at }) => ({ id, account, headline, at: stamp(new Date(at)) })),
    wantLinks: [...new Set(plan.map((p) => p.post?.artist).filter(Boolean))]
      .filter((name) => !linked.has(name))
      .map((name) => ({ name, category: artists.get(name)?.category ?? null, search: goodsSearch(artists.get(name)) }))
      .filter((want) => want.search)
      .slice(0, WANTS),
    posts: db.prepare('SELECT * FROM posts ORDER BY updated_at DESC LIMIT ?').all(POSTS).map((p) => ({ ...p, steps: JSON.parse(p.steps) })).map((p) => ({
      id: p.id, account: p.account, accountName: names[p.account] ?? '', slot: p.slot, mode: p.mode, status: p.status, headline: p.headline, category: p.category, error: p.error, reason: p.reason,
      main: p.main_text, reply: p.reply_text, steps: p.steps, at: stamp(new Date(p.posted_at ?? p.updated_at)), ...sentView(p, p.steps, now),
      picture: p.picture && existsSync(join(CARDS, p.picture)) ? { src: `/cards/${p.picture}`, alt: p.alt } : null,
      ...(byId.has(p.account) ? retryPlan(p, byId.get(p.account)) : { canRetry: false }),
    })),
    links: db.prepare('SELECT * FROM links ORDER BY artist IS NULL, artist, account IS NULL, account, id DESC').all(),
    openings: openings.map((o) => ({ ...o, site: siteName(o.site), doubt: doubtOf(o) })),
    shows: db.prepare('SELECT id, title, start_date, end_date, venue, artist, category, rank, sample FROM shows WHERE artist IS NOT NULL AND end_date >= ? ORDER BY start_date').all(today).map((s) => ({ ...s, doubt: doubtOf(s) })),
    unmatched: db.prepare('SELECT id, title, start_date, venue FROM shows WHERE artist IS NULL AND end_date >= ? ORDER BY start_date LIMIT 100').all(today),
    artistNames: [...artists.keys()],
    cost: {
      perPost: perPost(settings),
      perMonth: paid.reduce((sum, a) => sum + perPost(settings) * mostPosts(a, settings) * 30, 0),
      spent: db.prepare('SELECT COALESCE(SUM(cost), 0) n FROM posts WHERE created_at >= ?').get(fromKst(`${today.slice(0, 7)}-01`).toISOString()).n,
    },
  };
}
