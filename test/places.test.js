// 한 계정의 글을 X와 Threads에 함께 올리기. 두 곳 모두 연습용 서버이고, 진짜 X와 Threads에는 접속하지 않는다.
import assert from 'node:assert/strict';
import test from 'node:test';
import { getAccount, putAccount, rulesOf, saveAccount } from '../src/accounts.js';
import { loadSamples } from '../src/collect.js';
import { saveSettings } from '../src/db.js';
import { sendFixes, writeFixes } from '../src/fixes.js';
import { GENRES } from '../src/genres.js';
import { runSlot } from '../src/pipeline.js';
import { createThreads, forThreads } from '../src/platforms/threads.js';
import { createX } from '../src/platforms/x.js';
import { addLink } from '../src/products.js';
import { runRound } from '../src/round.js';
import { nextWork } from '../src/schedule.js';
import { fromKst } from '../src/time.js';
import { ACCOUNT, KEYS, THREADS_ACCOUNT, fakeThreads, fakeX, tempDb } from './helpers.js';

const at = (text) => fromKst(text);
const NOON = '2026-12-29 12:00';

/** 두 곳에 모두 연결해 둔 계정 하나. run은 그 계정의 글 하나를 when에 올린다. */
async function setup(t) {
  const db = tempDb(t);
  const [x, threads] = [await fakeX(t), await fakeThreads(t)];
  loadSamples(db, at(NOON));
  db.exec('UPDATE shows SET sample = 0');
  saveSettings(db, { collect: { kopis: { ok: true, at: at(NOON).toISOString(), count: 40, matched: 40 } } });
  const account = putAccount(db, { name: '시험 계정', categories: Object.keys(GENRES), times: ['12:00'] }, at('2026-12-01 00:00'));
  saveAccount(db, account, { mode: 'live', via: 'api', x: ACCOUNT, threads: THREADS_ACCOUNT });
  addLink(db, { name: '콘서트 망원경', url: 'https://link.coupang.com/a/two' });
  const deps = {
    publisher: () => createX(KEYS, { ...x.token, until: Date.now() + 3600000 }, { base: x.base }),
    threads: () => createThreads({ access: threads.token, at: Date.now(), until: Date.now() + 3600000 }, { id: THREADS_ACCOUNT.id, base: threads.base, waits: [0, 0] }),
    show: async () => { throw new Error('부르면 안 됨'); }, collect: async () => {},
  };
  const run = (when = NOON, { slot = NOON, delays = [] } = {}) => runSlot({ db, secrets: KEYS, account, slot, now: () => at(when), delays, deps });
  const post = (slot = NOON) => {
    const { threads: sent, steps, ...row } = db.prepare('SELECT * FROM posts WHERE slot = ?').get(slot);
    return { ...row, threads: JSON.parse(sent), states: JSON.parse(steps).map((s) => s.state), note: (id) => JSON.parse(steps).find((s) => s.id === id).note };
  };
  const fix = async (when) => { writeFixes(db, at(when)); await sendFixes({ db, secrets: () => KEYS, log: () => {}, now: () => at(when), deps }); };
  /** 프로그램이 깨어났을 때 하는 일을 모두 하고, 기록에 남긴 줄을 돌려준다. */
  const round = async (when) => { const log = []; await runRound({ db, secrets: () => KEYS, log: (line) => log.push(line), now: () => at(when), delays: [], deps }); return log; };
  /** 올린 글에 적은 첫 공연의 장소나 티켓 시각이 바뀐 것 */
  const change = () => {
    const [told] = JSON.parse(post().facts);
    if (told.kind === 'show') db.prepare("UPDATE shows SET venue = '새로 정한 공연장' WHERE id = ?").run(told.id);
    else db.prepare("UPDATE openings SET open_at = '2027-01-20 20:00' WHERE id = ?").run(told.id);
  };
  return { db, x, threads, account, run, post, fix, round, change, count: () => [x.posts.length, threads.posts.length] };
}

test('연결한 두 곳에 같은 글과 댓글을 올린다', async (t) => {
  const { db, x, threads, run, post, count } = await setup(t);
  assert.equal((await run()).result, 'posted');
  assert.deepEqual(count(), [2, 2]);
  const [main, reply] = threads.posts;
  assert.deepEqual([main.text, main.topic_tag], [forThreads(x.posts[0].text).text, forThreads(x.posts[0].text).topic_tag]);
  assert.deepEqual([reply.text, reply.reply_to_id], [x.posts[1].text, main.id]);
  assert.equal(x.posts[1].reply.in_reply_to_tweet_id, x.posts[0].id);

  const saved = post();
  assert.deepEqual([saved.main_id, saved.reply_id, saved.send_key], [x.posts[0].id, x.posts[1].id, null]);
  assert.deepEqual(saved.threads, { main: main.id, reply: reply.id, key: null, link: `https://www.threads.com/@concert_threads/post/${main.id}` });
  assert.deepEqual([saved.note('post'), saved.note('reply')], ['X에 올렸어요 · Threads에 올렸어요', 'X에 달았어요 · Threads에 달았어요']);
  assert.equal(saved.cost.toFixed(3), '0.215', '값은 X에만 든다');
  assert.equal(db.prepare('SELECT use_count FROM links').get().use_count, 1, '같은 링크를 두 번 쓴 것으로 세지 않는다');
  assert.equal((await run()).result, 'busy');
});

test('한 곳이 실패해도 다른 곳에는 올리고, 다음에는 빠진 곳에만 올린다', async (t) => {
  const { x, threads, run, post, count } = await setup(t);
  threads.refusals = [threads.oops(100, '글을 못 받아요')];
  const { result, error } = await run();
  assert.deepEqual([result, error.missing, count()], ['reply_failed', ['Threads'], [2, 0]]);
  assert.match(post().note('post'), /^X에 올렸어요 · Threads가 거절했어요: 글을 못 받아요$/);
  assert.equal((await run('2026-12-29 13:00')).result, 'posted');
  assert.deepEqual(count(), [2, 2]);
  assert.equal(threads.posts[0].text, forThreads(x.posts[0].text).text);
  assert.equal(post().error, null);
});

test('X가 막혀도 Threads에는 올리고, 잠깐의 문제면 빠진 곳만 바로 다시 해 본다', async (t) => {
  const { x, threads, run, post, count } = await setup(t);
  const busy = { status: 503, body: { title: 'Service Unavailable' } };
  x.plan = [busy];
  assert.equal((await run(NOON, { delays: [1, 1] })).result, 'posted');
  assert.deepEqual(count(), [2, 2]);
  assert.equal(forThreads(x.posts[0].text).text, threads.posts[0].text);
  assert.deepEqual([post().posted_at, post().status], [at(NOON).toISOString(), 'posted']);
  assert.deepEqual(post().states, Array(6).fill('done'), '다시 시도해도 앞에서 끝낸 단계는 끝난 채로 남는다');
});

test('날이 바뀌었거나 그사이 바로잡은 글은 빠진 곳에 뒤늦게 올리지 않는다', async (t) => {
  const late = await setup(t);
  late.threads.refusals = [late.threads.oops(100, '안 돼요')];
  await late.run();
  assert.equal((await late.run('2026-12-30 09:00')).result, 'posted');
  assert.deepEqual(late.count(), [2, 0]);

  const fixed = await setup(t);
  fixed.threads.refusals = [fixed.threads.oops(100, '안 돼요')];
  await fixed.run();
  fixed.db.exec(`UPDATE posts SET fixes = '[{"text":"바로잡음","id":"1"}]'`);
  assert.equal((await fixed.run('2026-12-29 13:00')).result, 'posted');
  assert.deepEqual(fixed.count(), [2, 0]);
});

test('두 곳 다 끊겨서 다음 날에야 한 곳에 올라간 것을 알았으면, 다른 곳에 하루 지난 글을 올리지 않는다', async (t) => {
  const { x, threads, run, post, count } = await setup(t);
  x.plan = ['drop'];
  threads.plan = ['saved-then-drop'];
  assert.equal((await run()).result, 'failed');
  assert.deepEqual([count(), post().posted_at], [[0, 1], null]);
  assert.equal((await run('2026-12-30 09:00')).result, 'posted');
  assert.deepEqual([count(), post().threads.main, threads.posts[1].reply_to_id], [[0, 2], threads.posts[0].id, threads.posts[0].id]);
});

test('올라갔는지 모르는 곳이 남은 글은 하루가 지나도 확인하고, 그동안 다른 곳에 단 바로잡는 댓글도 단다', async (t) => {
  const { db, x, threads, run, post, fix, round, change, count } = await setup(t);
  saveSettings(db, { makeUp: false });
  x.plan = ['saved-then-drop'];
  assert.equal((await run()).result, 'reply_failed');
  change();
  await fix('2026-12-29 13:00');
  assert.deepEqual([count(), post().main_id], [[1, 3], null], 'X에 올라간 것을 아직 모른다');
  assert.match((await round('2026-12-31 09:00'))[0], /\(마저 올리기\) posted$/);
  const [main, reply, fixed] = x.posts;
  assert.deepEqual([post().main_id, post().reply_id, count()], [main.id, reply.id, [3, 3]]);
  assert.deepEqual([fixed.text, fixed.reply.in_reply_to_tweet_id], [threads.posts[2].text, main.id]);
  assert.deepEqual([await round('2026-12-31 10:00'), count()], [['올릴 차례가 아니에요.'], [3, 3]]);
});

test('Threads만 연결한 계정은 X를 부르지 않고, 올린 글을 다시 고르지 않는다', async (t) => {
  const { db, x, threads, account, run, post, count } = await setup(t);
  saveAccount(db, account, { x: null });
  assert.equal(nextWork(db, rulesOf(db, getAccount(db, account)), at(NOON)).slot, NOON);
  assert.equal((await run()).result, 'posted');
  assert.deepEqual([count(), x.requests.length, post().main_id, post().cost], [[0, 2], 0, null, 0]);
  assert.notEqual(nextWork(db, rulesOf(db, getAccount(db, account)), at('2026-12-29 12:30'))?.slot, NOON);
  await run('2026-12-29 15:00', { slot: '2026-12-29 15:00' });
  assert.notEqual(post('2026-12-29 15:00').topic, post().topic);
  assert.equal(threads.posts.length, 4);
});

test('Threads에 올리다 끊기면 올라갔는지부터 확인해서 두 번 올리지 않는다', async (t) => {
  const { threads, run, post, count } = await setup(t);
  threads.plan = ['saved-then-drop'];
  const { result } = await run();
  assert.deepEqual([result, count()], ['reply_failed', [2, 1]]);
  assert.deepEqual([post().threads.main, typeof post().threads.key], [null, 'string']);
  assert.equal((await run('2026-12-30 09:00')).result, 'posted', '날이 바뀌어도 올라간 글에는 댓글을 단다');
  assert.deepEqual([count(), post().threads.main, threads.posts[1].reply_to_id], [[2, 2], threads.posts[0].id, threads.posts[0].id]);
});

test('Threads에만 올리다 끊겼고 올라가지 않았으면, 다음에 그날에 맞게 새로 쓴다', async (t) => {
  const { db, threads, account, run, post } = await setup(t);
  saveAccount(db, account, { x: null });
  threads.plan = ['drop'];
  assert.equal((await run()).result, 'failed');
  const { main_text: first, threads: { key } } = post();
  assert.ok(key);
  db.exec("UPDATE posts SET main_text = '전에 써 둔 글'");
  assert.equal((await run('2026-12-29 13:00')).result, 'posted');
  assert.deepEqual([post().main_text, threads.posts.length], [first, 2]);
});

test('연결이 풀린 곳만 끊고, 두 곳 다 끊기면 다시 연결할 때까지 올리지 않는다', async (t) => {
  const { db, x, threads, account, run, count } = await setup(t);
  threads.refusals = [threads.oops(190, '만료')];
  assert.equal((await run()).result, 'reply_failed');
  const now = getAccount(db, account);
  assert.deepEqual([now.threads, now.x.id, now.mode, count()], [null, ACCOUNT.id, 'live', [2, 0]]);

  saveAccount(db, account, { x: null });
  assert.equal(nextWork(db, rulesOf(db, getAccount(db, account)), at('2026-12-30 10:00')), null);
  const { result, error } = await run('2026-12-30 12:00', { slot: '2026-12-30 12:00' });
  assert.deepEqual([result, error.message], ['failed', '계정 연결이 풀려서 올리지 않았어요. 설정에서 다시 연결해 주세요.']);
});

test('바로잡는 댓글은 올라간 곳마다 달고, 한 곳이 답하지 않으면 거기만 다음에 단다', async (t) => {
  const { x, threads, run, post, fix, change } = await setup(t);
  await run();
  change();
  x.plan = [{ status: 503, body: {} }];
  await fix('2026-12-29 13:00');
  assert.deepEqual(JSON.parse(post().fixes).map(({ place, id }) => [place, Boolean(id)]), [['x', false], ['threads', true]]);
  await fix('2026-12-29 14:00');
  assert.deepEqual(JSON.parse(post().fixes).map(({ place, id }) => [place, id]), [['x', x.posts[2].id], ['threads', threads.posts[2].id]]);
  assert.deepEqual([x.posts[2].reply.in_reply_to_tweet_id, threads.posts[2].reply_to_id], [x.posts[0].id, threads.posts[0].id]);
  assert.equal(x.posts[2].text, threads.posts[2].text);
  await fix('2026-12-29 15:00');
  assert.deepEqual([x.posts.length, threads.posts.length], [3, 3]);
});
