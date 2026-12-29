// 계정 하나의 게시 시각 하나를 처음부터 끝까지 처리한다. 진행 상황은 단계마다 저장해서 대시보드가 그대로 보여 준다.
import { getAccount, rulesOf, saveAccount } from './accounts.js';
import { loadArtists } from './artists.js';
import { collect, saveDetail } from './collect.js';
import { composeReply, writeMain } from './compose.js';
import { getSettings, transaction } from './db.js';
import { RemoteError, wait } from './http.js';
import { clearPin } from './pins.js';
import { connectX } from './platforms/connect.js';
import { fillFromCoupang, markUsed, pickLinks } from './products.js';
import { getShow } from './sources/kopis.js';
import { SITES } from './sources/sites.js';
import { hoursSince, kst } from './time.js';
import { chooseTopic, readTopicData } from './topics.js';

export const STEPS = [
  { id: 'collect', name: '일정 수집' },
  { id: 'topic', name: '주제 고르기' },
  { id: 'products', name: '상품 연결' },
  { id: 'write', name: '글쓰기' },
  { id: 'post', name: '글 올리기' },
  { id: 'reply', name: '댓글 달기' },
];

const STALE_HOURS = 0.5;
const COLLECT_EVERY_HOURS = 2.5; // 새 소식은 3시간쯤마다 올라가므로, 올리기 전에 새로 받게 한다.
const COLLECT_AGAIN_HOURS = 0.5; // 방금 받지 못했으면 계정마다 또 두드리지 않는다.
const CONFIRM_EVERY_HOURS = 6;
const CONFIRM_PAUSE = 200; // KOPIS는 잇따라 묻는 것을 막는다.
const MAX_DATA_AGE_HOURS = 72;
const RETRY_DELAYS = [30, 120, 300, 900].map((s) => s * 1000);

const testPublisher = {
  async post({ replyTo }) { return replyTo ? 'test-reply' : 'test-main'; },
  async findSent() { return null; },
};

function getPost(db, account, slot) {
  const row = db.prepare('SELECT * FROM posts WHERE account = ? AND slot = ?').get(account, slot);
  return row && { ...row, steps: JSON.parse(row.steps), items: JSON.parse(row.items), link_ids: JSON.parse(row.link_ids) };
}

function update(db, id, patch) {
  const fields = { ...patch, updated_at: new Date().toISOString() };
  for (const key of ['steps', 'items', 'link_ids']) if (key in fields) fields[key] = JSON.stringify(fields[key]);
  const names = Object.keys(fields);
  db.prepare(`UPDATE posts SET ${names.map((n) => `${n} = ?`).join(', ')} WHERE id = ?`).run(...names.map((n) => fields[n]), id);
}

const later = (ms) => (ms < 60000 ? `${Math.round(ms / 1000)}초` : `${Math.round(ms / 60000)}분`);

/** PC가 꺼지는 등으로 중간에 멈춘 실행을 정리한다. */
export function closeStopped(db, now = new Date()) {
  const limit = new Date(now.getTime() - STALE_HOURS * 3600000).toISOString();
  db.prepare(`UPDATE posts SET status = CASE WHEN main_id IS NULL THEN 'failed' ELSE 'reply_failed' END,
    error = '진행하던 중에 프로그램이 멈췄어요.', steps = replace(steps, '"state":"running"', '"state":"failed"')
    WHERE status = 'running' AND updated_at < ?`).run(limit);
}

/** 이 시각의 자리를 잡는다. 다른 실행이 진행 중이거나(다른 계정이어도) 이미 끝난 시각이면 null */
function claim(db, { id, mode }, slot, now) {
  closeStopped(db, now);
  return transaction(db, () => {
    if (db.prepare("SELECT 1 FROM posts WHERE status = 'running'").get()) return null;
    const row = getPost(db, id, slot);
    const stamp = now.toISOString();
    if (!row) {
      db.prepare("INSERT INTO posts (account, slot, mode, status, created_at, updated_at) VALUES (?, ?, ?, 'running', ?, ?)").run(id, slot, mode, stamp, stamp);
    } else if (['posted', 'rested'].includes(row.status)) {
      return null;
    } else {
      // 글이 올라갔거나 올라갔을 수 있으면 처음 모드를 지키고, 아니면 지금 모드로 새로 시작한다.
      const keep = row.main_id || row.send_key;
      db.prepare("UPDATE posts SET status = 'running', error = NULL, mode = ?, updated_at = ? WHERE id = ?").run(keep ? row.mode : mode, stamp, row.id);
    }
    return getPost(db, id, slot);
  });
}

function stepper(db, post) {
  const steps = STEPS.map(({ id }) => post.steps.find((s) => s.id === id) ?? { id, state: 'waiting', note: '' });
  const set = (id, state, note = '') => {
    Object.assign(steps.find((s) => s.id === id), { state, note, at: new Date().toISOString() });
    update(db, post.id, { steps });
  };
  return {
    start: (id) => set(id, 'running'),
    done: (id, note) => set(id, 'done', note),
    skip: (id, note) => set(id, 'skipped', note),
    fail(note) {
      const at = steps.find((s) => s.state === 'running');
      if (at) set(at.id, 'failed', note);
    },
  };
}

async function gather({ db, secrets, mode, now, step, collectFn }) {
  step.start('collect');
  const { kopis: last } = getSettings(db).collect;
  if (hoursSince(last?.at, now) >= COLLECT_EVERY_HOURS && hoursSince(last?.failedAt, now) >= COLLECT_AGAIN_HOURS) await collectFn({ db, secrets, now });
  const { collect: { kopis, ...sites } } = getSettings(db);
  if (mode === 'live' && hoursSince(kopis?.at, now) > MAX_DATA_AGE_HOURS) {
    throw new Error(`3일 안에 받은 공연 일정이 없어서 게시를 멈췄어요. ${kopis?.error ?? ''}`.trim());
  }
  const parts = [];
  if (kopis?.at) parts.push(`공연 ${kopis.count}건${kopis.ok ? '' : ' (이전 자료)'}`);
  else parts.push('예시 공연');
  const notices = Object.keys(SITES).filter((key) => sites[key]?.at);
  const old = notices.filter((key) => !sites[key].ok).length;
  if (notices.length) parts.push(`티켓 소식 ${notices.length}곳${old ? ` (${old}곳은 이전 자료)` : ''}`);
  step.done('collect', parts.join(' · '));
}

/** 공연 이름을 걸고 쓰는 글은 올리기 직전에 KOPIS에서 날짜와 장소를 한 번 더 확인한다. 달라진 것이 있으면 false */
async function confirmShows({ db, secrets, topic, now, showFn }) {
  if (!['show', 'again'].includes(topic.kind) || !secrets.kopisKey) return true;
  const old = topic.shows.filter((show) => !show.sample && hoursSince(show.checked_at, now) >= CONFIRM_EVERY_HOURS);
  let same = true;
  for (const [i, show] of old.entries()) {
    if (i) await wait(CONFIRM_PAUSE);
    const latest = await showFn(secrets.kopisKey, show.id);
    if (latest) saveDetail(db, latest, now);
    else db.prepare('DELETE FROM shows WHERE id = ?').run(show.id);
    if (!latest || latest.start !== show.start_date || latest.end !== show.end_date || latest.times !== show.times || latest.venue !== show.venue) same = false;
  }
  return same;
}

/** 정해 둔 글이나 규칙이 고른 글. 알릴 것이 없으면 topic이 null이다. */
async function choose({ db, secrets, rules, slot, now, extra, step, showFn }) {
  step.start('topic');
  for (let tries = 0; tries < 8; tries += 1) {
    const [data] = readTopicData(db, [rules]);
    const choice = chooseTopic(data, slot, now, { extra });
    const { topic, by, note } = choice;
    if (!topic) {
      step.skip('topic', by === 'me' ? '쉬기로 정해 둔 시각이에요' : '새로 알릴 소식이 없어요');
      return choice;
    }
    if (await confirmShows({ db, secrets, topic, now, showFn })) {
      step.done('topic', [topic.reason, note].filter(Boolean).join(' · '));
      return choice;
    }
  }
  throw new Error('공연 정보가 계속 바뀌어서 글을 고르지 못했어요. 잠시 뒤 다시 시도해 주세요.');
}

async function connectProducts({ db, secrets, account, artist, now, step, fillFn }) {
  step.start('products');
  let trouble = '';
  if (secrets.coupangAccessKey && secrets.coupangSecretKey) {
    // 상품 찾기가 실패해도 글은 올라가야 하므로 기록만 남기고 넘어간다.
    await fillFn(db, { artist, keys: secrets, now }).catch((error) => { trouble = ` (${error.message})`; });
  }
  const picked = pickLinks(db, artist?.name, account);
  if (picked.links.length) step.done('products', `${picked.links.length}개${trouble}`);
  else step.skip('products', `등록된 링크가 없어요${trouble}`);
  return picked;
}

/**
 * 보내다가 연결이 끊기면 올라갔는지 알 수 없다. 그때는 보낸 표시(send_key)를 남겨 두고,
 * 다음 시도에서 내 최근 글을 먼저 확인한 뒤 확실히 없을 때만 다시 보낸다.
 */
async function send({ db, post, publisher, x, message, part }) {
  const findSent = () => publisher.findSent({ account: x, text: message.text, replyTo: message.replyTo });
  const remember = (key) => { post.send_key = key; update(db, post.id, { send_key: key }); };
  if (post.send_key?.startsWith(part)) {
    const found = await findSent();
    if (found) return found;
  } else {
    remember(`${part}-${post.id}-${Date.now()}`);
  }
  try {
    return await publisher.post({ ...message, key: post.send_key });
  } catch (error) {
    if (error.code === 'duplicate') {
      const found = await findSent();
      if (found) return found;
    }
    const refused = error instanceof RemoteError && error.status >= 400 && error.status < 500;
    if (refused || error.unsent) remember(null);
    throw error;
  }
}

/** 결과: 'posted' | 'rested'(알릴 것이 없는 정해진 시각) | 'nothing'(더 올릴 것이 없을 때) */
async function attempt({ db, secrets, post, now, extra, deps }) {
  const { mode, slot } = post;
  const step = stepper(db, post);
  const rules = { ...rulesOf(db, getAccount(db, post.account)), mode };
  const { id: account, x } = rules;
  const publisher = mode === 'live' ? deps.publisher(rules, secrets) : testPublisher;
  try {
    if (mode === 'live' && !x) throw new Error('X 계정 연결이 풀려서 올리지 않았어요. 설정에서 다시 연결해 주세요.');

    if (!post.main_id) {
      if (!post.send_key) {
        await gather({ db, secrets, mode, now, step, collectFn: deps.collect });
        const choice = await choose({ db, secrets, rules, slot, now, extra, step, showFn: deps.show });
        const { topic } = choice;
        if (!topic && extra) {
          db.prepare('DELETE FROM posts WHERE id = ?').run(post.id);
          return 'nothing';
        }
        if (!topic) {
          clearPin(db, account, slot);
          update(db, post.id, { status: 'rested', error: null, reason: choice.by === 'me' ? '쉬기로 정해 둔 시각이에요' : '새로 알릴 소식이 없었어요' });
          return 'rested';
        }
        const artist = loadArtists(db).find((a) => a.name === topic.artist);
        let reply = null;
        if (topic.kind === 'text') step.skip('products', '직접 쓴 글에는 댓글을 달지 않아요');
        else reply = composeReply(await connectProducts({ db, secrets, account, artist, now, step, fillFn: deps.fill }));
        step.start('write');
        Object.assign(post, {
          main_text: writeMain(choice, { artist, today: kst(now).date, ads: Boolean(reply) }), reply_text: reply?.text ?? null, link_ids: reply?.linkIds ?? [],
        });
        update(db, post.id, {
          kind: topic.kind, topic: topic.topic, headline: topic.headline, reason: topic.reason,
          category: topic.category, artist: topic.artist, items: topic.items,
          main_text: post.main_text, reply_text: post.reply_text, link_ids: post.link_ids,
        });
        step.done('write', topic.headline);
      }
      step.start('post');
      post.main_id = await send({ db, post, publisher, x, part: 'main', message: { text: post.main_text } });
      post.send_key = null;
      post.cost += publisher.price?.plain ?? 0;
      update(db, post.id, { main_id: post.main_id, send_key: null, cost: post.cost, posted_at: new Date().toISOString() });
      clearPin(db, account, slot);
      step.done('post', mode === 'live' ? '올렸어요' : '시험이라 실제로 보내지 않았어요');
    }

    if (post.reply_text && !post.reply_id) {
      step.start('reply');
      const message = { text: post.reply_text, replyTo: post.main_id, parent: post.main_text, ad: true };
      post.reply_id = await send({ db, post, publisher, x, part: 'reply', message });
      post.cost += publisher.price?.withLink ?? 0;
      update(db, post.id, { reply_id: post.reply_id, send_key: null, cost: post.cost });
      if (mode === 'live') markUsed(db, post.link_ids, now);
      step.done('reply', mode === 'live' ? '달았어요' : '시험이라 실제로 보내지 않았어요');
    } else if (!post.reply_text) {
      step.skip('reply', '상품 링크가 없어서 건너뛰었어요');
    }
    update(db, post.id, { status: 'posted', error: null });
    return 'posted';
  } catch (error) {
    // 로그인이 풀렸거나 X가 막았으면 연결을 끊어서, 사람이 확인할 때까지 다시 두드리지 않는다.
    if (error.reconnect) saveAccount(db, account, { x: null });
    step.fail(error.message);
    update(db, post.id, { error: error.message });
    throw error;
  } finally {
    await publisher.close?.();
  }
}

/**
 * account는 계정 번호. 결과: 'posted' | 'rested' | 'reply_failed' | 'failed' | 'busy' | 'nothing'
 * 연결 오류처럼 잠깐의 문제는 간격을 두고 다시 시도한다.
 * extra면 더 올릴 소식이 있을 때만 올리고, 없으면 흔적을 남기지 않는다.
 */
export async function runSlot({ db, secrets, account, slot, extra = false, now = () => new Date(), delays = RETRY_DELAYS, deps = {} }) {
  const all = {
    publisher: connectX, collect, show: getShow, fill: fillFromCoupang, ...deps,
  };
  const post = claim(db, getAccount(db, account), slot, now());
  if (!post) return { result: 'busy' };
  for (let tries = 0; ; tries += 1) {
    try {
      return { result: await attempt({ db, secrets, post, now: now(), extra, deps: all }), id: post.id };
    } catch (error) {
      if (error.retry && tries < delays.length) {
        update(db, post.id, { error: `${error.message} ${later(delays[tries])} 뒤 다시 시도해요.` });
        await wait(delays[tries]);
        continue;
      }
      const result = post.main_id ? 'reply_failed' : 'failed';
      update(db, post.id, { status: result, error: error.message });
      return { result, id: post.id, error };
    }
  }
}
