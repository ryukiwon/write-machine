// 계정 하나의 게시 시각 하나를 처음부터 끝까지 처리한다. 진행 상황은 단계마다 저장해서 대시보드가 그대로 보여 준다.
import { join } from 'node:path';
import { getAccount, rulesOf, saveAccount } from './accounts.js';
import { loadArtists } from './artists.js';
import { noteGone } from './cancel.js';
import { CARDS, altOf, cardOf, drawCard } from './card.js';
import { CHANNELS, channelsOf, isFresh, sentTo } from './channels.js';
import { collect, saveDetail, toldShows, whatIsDue } from './collect.js';
import { composeReply, writeMain } from './compose.js';
import { getSettings, saveSettings, transaction } from './db.js';
import { toldOf } from './facts.js';
import { RemoteError, wait } from './http.js';
import { clearPin } from './pins.js';
import { connectThreads, connectX } from './platforms/connect.js';
import { fillFromCoupang, markUsed, pickLinks } from './products.js';
import { turnOf } from './remarks.js';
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
const STOPPED = '진행하던 중에 프로그램이 멈췄어요.';
const CONFIRM_EVERY_HOURS = 6;
const CONFIRM_AGAIN_HOURS = 0.5; // 방금 답하지 않은 KOPIS를 계정마다 또 두드리지 않는다.
const CONFIRM_PAUSE = 200; // KOPIS는 잇따라 묻는 것을 막는다.
const MAX_DATA_AGE_HOURS = 72;
const RETRY_DELAYS = [30, 120, 300, 900].map((s) => s * 1000);

export const testPublisher = {
  async post({ replyTo }) { return replyTo ? 'test-reply' : 'test-main'; },
  async findSent() { return null; },
};

function getPost(db, account, slot) {
  const row = db.prepare('SELECT * FROM posts WHERE account = ? AND slot = ?').get(account, slot);
  return row && { ...row, steps: JSON.parse(row.steps), items: JSON.parse(row.items), link_ids: JSON.parse(row.link_ids) };
}

export function update(db, id, patch) {
  const fields = { ...patch, updated_at: new Date().toISOString() };
  for (const key of ['steps', 'items', 'link_ids', 'facts', 'fixes']) if (key in fields) fields[key] = JSON.stringify(fields[key]);
  const names = Object.keys(fields);
  db.prepare(`UPDATE posts SET ${names.map((n) => `${n} = ?`).join(', ')} WHERE id = ?`).run(...names.map((n) => fields[n]), id);
}

const later = (ms) => (ms < 60000 ? `${Math.round(ms / 1000)}초` : `${Math.round(ms / 60000)}분`);

/** PC가 꺼지는 등으로 중간에 멈춘 실행을 정리한다. */
export function closeStopped(db, now = new Date()) {
  const limit = new Date(now.getTime() - STALE_HOURS * 3600000).toISOString();
  db.prepare(`UPDATE posts SET status = CASE WHEN COALESCE(main_id, json_extract(threads, '$.main')) IS NULL THEN 'failed' ELSE 'reply_failed' END,
    error = ?, steps = replace(steps, '"state":"running"', '"state":"failed"')
    WHERE status = 'running' AND updated_at < ?`).run(STOPPED, limit);
}

/**
 * 이 시각의 자리를 잡는다. 다른 실행이 진행 중이거나(다른 계정이어도) 이미 끝난 시각이면 null.
 * before는 지난번에 어떻게 실패했는지, unsure는 지난번에 보내다 끊겨서 올라갔는지 모르는 글인지
 */
function claim(db, { id, mode }, slot, now) {
  const isUnsure = (row) => Object.values(CHANNELS).map(({ read }) => read(row)).some(({ main, key }) => key && !main);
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
      const keep = row.main_id || row.send_key || row.threads;
      db.prepare("UPDATE posts SET status = 'running', error = NULL, mode = ?, updated_at = ? WHERE id = ?").run(keep ? row.mode : mode, stamp, row.id);
    }
    return { ...getPost(db, id, slot), before: row && row.error !== STOPPED ? row.status : null, unsure: Boolean(row) && isUnsure(row) };
  });
}

/** 단계마다 어디까지 했는지 적는다. 다시 시도할 때도 앞에서 끝낸 단계는 끝난 채로 둔다. */
function stepper(db, post) {
  const blank = (id) => ({ id, state: 'waiting', note: '' });
  post.steps = STEPS.map(({ id }) => post.steps.find((s) => s.id === id) ?? blank(id));
  const set = (id, state, note = '') => {
    Object.assign(post.steps.find((s) => s.id === id), { state, note, at: new Date().toISOString() });
    update(db, post.id, { steps: post.steps });
  };
  return {
    restart() { post.steps = STEPS.map(({ id }) => blank(id)); },
    start: (id) => set(id, 'running'),
    done: (id, note) => set(id, 'done', note),
    bad: (id, note) => set(id, 'failed', note),
    skip: (id, note) => set(id, 'skipped', note),
    fail(note) {
      const at = post.steps.find((s) => s.state === 'running');
      if (at) set(at.id, 'failed', note);
    },
  };
}

/** 새로 받을 때가 됐으면 공연 일정이나 티켓 소식을 받는다. */
export async function refresh({ db, secrets, now, collectFn = collect }) {
  const { shows, places } = whatIsDue(db, now);
  if (shows || places) await collectFn({ db, secrets, now, shows });
}

async function gather({ db, secrets, mode, now, step, collectFn }) {
  step.start('collect');
  await refresh({ db, secrets, now, collectFn });
  const { collect: { kopis, ...sites } } = getSettings(db);
  if (mode === 'live' && hoursSince(kopis?.at, now) > MAX_DATA_AGE_HOURS) {
    throw new Error(`3일 안에 받은 공연 일정이 없어서 게시를 멈췄어요. ${kopis?.error ?? ''}`.trim());
  }
  const parts = [];
  if (kopis?.at) parts.push(`공연 ${(kopis.count ?? 0).toLocaleString('ko')}건${kopis.ok ? '' : ' (이전 자료)'}`);
  else parts.push('예시 공연');
  const notices = Object.keys(SITES).filter((key) => sites[key]?.at);
  const old = notices.filter((key) => !sites[key].ok).length;
  if (notices.length) parts.push(`티켓 소식 ${notices.length}곳${old ? ` (${old}곳은 이전 자료)` : ''}`);
  step.done('collect', parts.join(' · '));
}

/** 바깥에서 답을 받지 못했다고 글까지 멈추지는 않는다. 전에 읽은 대로 올리고, 나중에 달라진 것을 알게 되면 댓글로 바로잡는다. */
const orSaved = (error) => { if (error.name !== 'RemoteError') throw error; return false; };

/**
 * 올리기 직전에, 읽은 지 오래된 공연을 KOPIS에서 다시 확인한다. 다시 읽은 것이 있으면 참. asked는 이번에 이미 물어본 것
 * 답이 없으면 그때를 적어 두고, 다른 계정의 글을 올릴 때는 기다리지 않는다.
 */
async function rereadShows({ db, secrets, topic, now, showFn, asked }) {
  const { collect: { kopis, ...sites } } = getSettings(db);
  if (!secrets.kopisKey || hoursSince(kopis?.failedAt, now) < CONFIRM_AGAIN_HOURS) return false;
  const old = topic.shows.filter((show) => !show.sample && !asked.has(show.id) && hoursSince(show.checked_at, now) >= CONFIRM_EVERY_HOURS);
  const read = async (show) => {
    const latest = await showFn(secrets.kopisKey, show.id);
    if (latest) saveDetail(db, latest, now);
    else if (toldShows(db, now).has(show.id)) noteGone(db, show, now);
    else db.prepare('DELETE FROM shows WHERE id = ?').run(show.id);
    return true;
  };
  let found = false;
  for (const [i, show] of old.entries()) {
    if (i) await wait(CONFIRM_PAUSE);
    asked.add(show.id);
    if (!await read(show).catch(orSaved)) {
      saveSettings(db, { collect: { ...sites, kopis: { ...kopis, failedAt: now.toISOString() } } });
      break;
    }
    found = true;
  }
  return found;
}

/** 정해 둔 글이나 규칙이 고른 글. 알릴 것이 없으면 topic이 null이다. */
async function choose({ db, secrets, rules, slot, now, extra, step, showFn }) {
  step.start('topic');
  const asked = new Set();
  for (let tries = 0; tries < 8; tries += 1) {
    const [data] = readTopicData(db, [rules]);
    const choice = chooseTopic(data, slot, now, { extra });
    const { topic, by, note } = choice;
    if (!topic) {
      step.skip('topic', by === 'me' ? '쉬기로 정해 둔 시각이에요' : '새로 알릴 소식이 없어요');
      return choice;
    }
    // 다시 읽은 것이 있으면 바뀌었거나 의심스러워졌을 수 있어서 처음부터 다시 고른다.
    if (!await rereadShows({ db, secrets, topic, now, showFn, asked })) {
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

/** 글과 함께 올릴 그림을 그린다. 그리지 못해도 글은 올라가야 하므로 까닭(trouble)만 돌려준다. */
async function draw({ topic, rules, today, id, folder, drawFn }) {
  const card = rules.pictures ? cardOf(topic, { today, tone: rules.categories[0] }) : null;
  if (!card) return {};
  try {
    await drawFn(card, join(folder, `${id}.png`));
    return { picture: `${id}.png`, alt: altOf(card) };
  } catch (error) {
    return { trouble: `그림은 못 그렸어요 (${error.message})` };
  }
}

/**
 * 보내다가 연결이 끊기면 올라갔는지 알 수 없다. 그때는 보낸 표시(key)를 남겨 두고,
 * 다음 시도에서 정말 올라갔는지 먼저 확인한 뒤 확실히 없을 때만 다시 보낸다.
 * key는 전에 보내다 만 표시(없으면 null), remember는 표시를 저장하거나 지우는 함수.
 * Threads처럼 글을 먼저 만들어 두고(prepare) 올리는 곳에서는, 만들어 둔 글의 번호가 표시가 된다.
 */
export async function send({ publisher, account, message, name, key, remember }) {
  const findSent = () => publisher.findSent({ account, text: message.text, replyTo: message.replyTo, key });
  const found = key && await findSent();
  if (found) return found;
  if (key && publisher.prepare) remember(null);
  const mine = publisher.prepare ? await publisher.prepare(message) : key ?? `${name}-${Date.now()}`;
  if (mine !== key) remember(mine);
  try {
    return await publisher.post({ ...message, key: mine });
  } catch (error) {
    if (error.code === 'duplicate') {
      const sent = await findSent();
      if (sent) return sent;
    }
    const refused = error instanceof RemoteError && error.status >= 400 && error.status < 500;
    if (refused || error.unsent) remember(null);
    throw error;
  }
}

/**
 * 이 글을 올릴 곳들. 시험이면 아무 데도 보내지 않고 X에 올린 것처럼 적는다.
 * sent는 그곳에 어디까지 올라갔는지, save는 그것을 고쳐 적는 함수
 */
function openPlaces({ db, post, rules, secrets, deps }) {
  const open = { x: deps.publisher, threads: deps.threads };
  const isLive = rules.mode === 'live';
  return (isLive ? channelsOf(rules) : ['x']).map((id) => {
    const { name, read, write } = CHANNELS[id];
    const sent = read(post);
    const save = (patch, more = {}) => {
      const columns = { ...write(Object.assign(sent, patch)), ...more };
      Object.assign(post, columns);
      update(db, post.id, columns);
    };
    return { id, name, user: rules[id], publisher: isLive ? open[id](rules, secrets) : testPublisher, sent, save };
  });
}

/** 곳마다 실패한 까닭을 하나로 묶는다. 하나라도 잠깐의 문제면 다시 시도한다. missing은 글이 올라가지 않은 곳의 이름 */
function troubleOf(troubles, places) {
  const missing = troubles.map(({ place }) => place).filter(({ sent }) => !sent.main).map(({ name }) => name);
  const errors = troubles.map(({ error }) => error);
  const all = errors.length === 1 ? errors[0] : Object.assign(new Error(errors.map(({ message }) => message).join(' ')), {
    retry: errors.some(({ retry }) => retry), detail: errors.map(({ detail }) => detail).filter(Boolean).join(' / '),
  });
  return Object.assign(all, { missing: missing.length < places.length ? missing : [] });
}

/** 결과: 'posted' | 'rested'(알릴 것이 없는 정해진 시각) | 'nothing'(더 올릴 것이 없을 때) */
async function attempt({ db, secrets, post, now, extra, deps }) {
  const { mode, slot } = post;
  const { date: today } = kst(now);
  const step = stepper(db, post);
  const rules = { ...rulesOf(db, getAccount(db, post.account)), mode };
  const { id: account } = rules;
  const places = openPlaces({ db, post, rules, secrets, deps });
  const troubles = [];
  /** 로그인이 풀렸거나 막힌 곳은 연결을 끊어서, 사람이 확인할 때까지 다시 두드리지 않는다. */
  const cut = ({ id }, error) => { if (error.reconnect) saveAccount(db, account, { [id]: null }); };
  /** list의 곳마다 work를 한다. 한 곳이 실패해도 다른 곳은 계속하고, 한 일과 실패한 까닭을 그 단계에 적는다. */
  const each = async (part, list, work) => {
    step.start(part);
    const notes = [];
    let isBad = false;
    for (const place of list) {
      try {
        notes.push(...await work(place));
      } catch (error) {
        cut(place, error);
        troubles.push({ place, error });
        notes.push(error.message);
        isBad = true;
      }
    }
    step[isBad ? 'bad' : 'done'](part, notes.filter(Boolean).join(' · '));
  };
  const sendPart = ({ publisher, user, sent, save }, part, message) => send({
    publisher, account: user, message, name: `${part}-${post.id}`, key: sent.key, remember: (key) => save({ key }),
  });
  try {
    if (!places.length) throw new Error('계정 연결이 풀려서 올리지 않았어요. 설정에서 다시 연결해 주세요.');

    // 올라가지 않은 것이 확실하면 처음부터 다시 고른다. 전에 써 둔 글을 그대로 보내면 그사이 날이 바뀌었을 때 'D-3' 같은 말이 틀린다.
    for (const place of post.unsure ? places.filter(({ sent }) => sent.key && !sent.main) : []) {
      const found = await place.publisher.findSent({ account: place.user, text: post.main_text, key: place.sent.key }).catch((error) => { cut(place, error); throw error; });
      if (!found) place.save({ key: null });
    }
    post.unsure = false;

    if (!sentTo(post).length && !places.some(({ sent }) => sent.key)) {
      step.restart();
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
      const turn = rules.talk ? turnOf(account, slot) : null;
      const main_text = writeMain(choice, { artist, today, ads: Boolean(reply), turn });
      const { picture = null, alt = null, trouble } = await draw({ topic, rules, today, id: post.id, folder: deps.cards, drawFn: deps.draw });
      // 연결을 끊은 곳에 전에 보내다 만 표시가 남아 있으면, 이제 다른 글이므로 함께 지운다.
      Object.assign(post, { main_text, reply_text: reply?.text ?? null, link_ids: reply?.linkIds ?? [], picture, alt, written: today, send_key: null, threads: null });
      update(db, post.id, {
        kind: topic.kind, topic: topic.topic, headline: topic.headline, reason: topic.reason,
        category: topic.category, artist: topic.artist, items: topic.items, facts: toldOf(topic, { pictured: Boolean(picture) }),
        main_text, reply_text: post.reply_text, link_ids: post.link_ids, picture, alt, written: today, send_key: null, threads: null,
      });
      step.done('write', [topic.headline, picture ? '그림 1장' : trouble].filter(Boolean).join(' · '));
    }

    const left = places.filter(({ sent }) => !sent.main && (sent.key || isFresh(post, today)));
    if (left.length) {
      await each('post', left, async (place) => {
        const { name, publisher, save } = place;
        let skipped = null;
        const picture = post.picture && { file: join(deps.cards, post.picture), alt: post.alt, skip: (why) => { skipped = why; } };
        const main = await sendPart(place, 'main', { text: post.main_text, ...(picture && { picture }) });
        const cost = post.cost + (publisher.price?.plain ?? 0) + (picture && !skipped ? publisher.price?.picture ?? 0 : 0);
        save({ main, key: null }, { cost, posted_at: post.posted_at ?? now.toISOString() });
        clearPin(db, account, slot);
        const link = await publisher.link?.(main).catch(() => null);
        if (link) save({ link });
        return [mode === 'live' ? `${name}에 올렸어요` : '시험이라 실제로 보내지 않았어요', skipped && `그림은 못 올렸어요 (${skipped})`];
      });
      if (!sentTo(post).length) throw troubleOf(troubles, places);
    }

    const quiet = places.filter(({ sent }) => sent.main && !sent.reply);
    if (!post.reply_text) step.skip('reply', '상품 링크가 없어서 건너뛰었어요');
    else if (quiet.length) {
      const isFirst = !Object.values(CHANNELS).some(({ read }) => read(post).reply);
      await each('reply', quiet, async (place) => {
        const reply = await sendPart(place, 'reply', { text: post.reply_text, replyTo: place.sent.main, parent: post.main_text, ad: true });
        place.save({ reply, key: null }, { cost: post.cost + (place.publisher.price?.withLink ?? 0) });
        return [mode === 'live' ? `${place.name}에 달았어요` : '시험이라 실제로 보내지 않았어요'];
      });
      if (mode === 'live' && isFirst && quiet.some(({ sent }) => sent.reply)) markUsed(db, post.link_ids, now);
    }
    if (troubles.length) throw troubleOf(troubles, places);
    update(db, post.id, { status: 'posted', error: null });
    return 'posted';
  } catch (error) {
    step.fail(error.message);
    update(db, post.id, { error: error.message });
    throw error;
  } finally {
    for (const { publisher } of places) await publisher.close?.();
  }
}

/**
 * account는 계정 번호. 결과: 'posted' | 'rested' | 'reply_failed'(한 곳에라도 올라갔지만 댓글이나 다른 곳이 빠졌다) | 'failed' | 'busy' | 'nothing'
 * 연결 오류처럼 잠깐의 문제는 간격을 두고 다시 시도한다.
 * extra면 더 올릴 소식이 있을 때만 올리고, 없으면 흔적을 남기지 않는다. again은 지난번에도 똑같이 실패한 글인지
 */
export async function runSlot({ db, secrets, account, slot, extra = false, now = () => new Date(), delays = RETRY_DELAYS, deps = {} }) {
  const all = {
    publisher: connectX, threads: connectThreads, collect, show: getShow, fill: fillFromCoupang, draw: drawCard, cards: CARDS, ...deps,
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
      const result = sentTo(post).length ? 'reply_failed' : 'failed';
      update(db, post.id, { status: result, error: error.message });
      return { result, id: post.id, error, again: post.before === result };
    }
  }
}
