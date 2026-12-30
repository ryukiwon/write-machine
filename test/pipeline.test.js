import assert from 'node:assert/strict';
import test from 'node:test';
import { getAccount, putAccount, rulesOf, saveAccount } from '../src/accounts.js';
import { loadArtists } from '../src/artists.js';
import { loadSamples } from '../src/collect.js';
import { DISCLOSURE } from '../src/compose.js';
import { saveSettings } from '../src/db.js';
import { GENRES } from '../src/genres.js';
import { closeStopped, runSlot } from '../src/pipeline.js';
import { planAhead } from '../src/plan.js';
import { createX } from '../src/platforms/x.js';
import { addLink } from '../src/products.js';
import { checkTimes, dueSlot, hasRoom, missedSlots, nextWork } from '../src/schedule.js';
import { looksLikeUrl } from '../src/text.js';
import { fromKst, stamp } from '../src/time.js';
import { readTopicData } from '../src/topics.js';
import { ACCOUNT, KEYS, fakeX, liveThrough, tempDb } from './helpers.js';

const NOW = new Date('2026-12-29T03:00:00Z');
const SLOT = '2026-12-29 12:00';
const at = (text) => fromKst(text);
const post = (db, slot = SLOT) => db.prepare('SELECT * FROM posts WHERE slot = ?').get(slot);

/** 모든 장르를 맡은 계정 하나. live면 공식 API로 연결해 둔다. */
async function setup(t, { live = true, links = true } = {}) {
  const db = tempDb(t);
  const x = await fakeX(t);
  loadSamples(db, NOW);
  const account = putAccount(db, { name: '시험 계정', categories: Object.keys(GENRES), times: ['12:00'] }, at('2026-12-01 00:00'));
  if (live) {
    db.exec('UPDATE shows SET sample = 0');
    saveAccount(db, account, { mode: 'live', via: 'api', x: ACCOUNT });
    saveSettings(db, { collect: { kopis: { ok: true, at: NOW.toISOString(), count: 40, matched: 40 } } });
  }
  if (links) addLink(db, { name: '콘서트 망원경', url: 'https://link.coupang.com/a/two' });
  const publisher = () => createX(KEYS, { ...x.token, until: Date.now() + 3600000 }, { base: x.base });
  const deps = { publisher, show: async () => { throw new Error('부르면 안 됨'); }, collect: async () => {} };
  const run = (over = {}) => runSlot({ db, secrets: KEYS, account, slot: SLOT, now: () => NOW, delays: [1, 1], ...over, deps: { ...deps, ...over.deps } });
  return { db, x, account, run, publisher };
}

test('글을 올리고 그 글에 광고 표시가 된 댓글을 단다', async (t) => {
  const { db, x, run } = await setup(t);
  assert.equal((await run()).result, 'posted');
  assert.equal(x.posts.length, 2);
  const [main, reply] = x.posts;
  assert.equal(looksLikeUrl(main.text), false);
  assert.equal(main.paid_partnership, undefined);
  assert.equal(reply.reply.in_reply_to_tweet_id, main.id);
  assert.equal(reply.paid_partnership, true);
  assert.ok(reply.text.startsWith(DISCLOSURE.coupang));
  assert.equal(post(db).cost.toFixed(3), '0.215');
  assert.equal(db.prepare('SELECT use_count FROM links').get().use_count, 1);
  assert.equal((await run()).result, 'busy', '같은 시각에는 다시 올리지 않는다');
  assert.equal(x.posts.length, 2);
});

test('상품 링크가 없으면 글만 올린다', async (t) => {
  const { db, x, run } = await setup(t, { links: false });
  assert.equal((await run()).result, 'posted');
  assert.equal(x.posts.length, 1);
  assert.doesNotMatch(x.posts[0].text, /댓글/);
  assert.equal(JSON.parse(post(db).steps).at(-1).state, 'skipped');
});

test('댓글만 실패하면 다음에는 댓글만 다시 단다', async (t) => {
  const { db, x, run } = await setup(t);
  x.plan = ['ok', { status: 402, body: { title: 'CreditsDepleted', detail: 'no credits' } }];
  assert.equal((await run()).result, 'reply_failed');
  assert.match(post(db).error, /크레딧/);
  assert.equal((await run()).result, 'posted');
  assert.equal(x.posts.length, 2);
  assert.equal(x.posts[1].reply.in_reply_to_tweet_id, x.posts[0].id);
});

test('보내는 도중 끊겨도 글이 두 번 올라가지 않는다', async (t) => {
  const { x, run } = await setup(t);
  x.plan = ['saved-then-drop', 'saved-then-drop'];
  assert.equal((await run()).result, 'posted');
  assert.equal(x.posts.length, 2);
  assert.equal(x.posts[1].reply.in_reply_to_tweet_id, x.posts[0].id);
});

test('올라가지 않은 채 끊기면 다시 보낸다', async (t) => {
  const { x, run } = await setup(t);
  x.plan = ['drop', { status: 503, body: { title: 'Service Unavailable' } }];
  assert.equal((await run()).result, 'posted');
  assert.equal(x.posts.length, 2);
});

test('지난번에 보내다 끊긴 글은 올라갔는지부터 확인하고, 올라가지 않았으면 그날에 맞게 새로 써서 올린다', async (t) => {
  for (const [broken, sent] of [['saved-then-drop', true], ['drop', false]]) {
    const { db, x, run } = await setup(t);
    x.plan = [broken];
    assert.equal((await run({ delays: [] })).result, 'failed');
    const before = post(db).main_text;
    assert.match(before, / D-10\n/);
    assert.equal((await run({ secrets: {}, now: () => new Date(NOW.getTime() + 86400000) })).result, 'posted');
    assert.equal(x.posts.length, 2);
    assert.equal(x.posts[1].reply.in_reply_to_tweet_id, x.posts[0].id);
    if (sent) assert.equal(x.posts[0].text, before);
    else assert.equal(x.posts[0].text, before.replace(' D-10', ' D-9'), '하루 지난 말을 그대로 보내지 않는다');
  }
});

test('X 연결이 풀렸으면 그 계정의 연결을 끊고, 다시 연결할 때까지 X를 부르지 않는다', async (t) => {
  const { db, x, account, run } = await setup(t);
  const publisher = () => createX(KEYS, { access: '끝난 토큰', refresh: '끝난 토큰', until: 0 }, { base: x.base });
  assert.equal((await run({ deps: { publisher } })).result, 'failed');
  assert.match(post(db).error, /연결이 풀렸어요/);
  assert.equal(getAccount(db, account).x, null);
  assert.equal(x.requests.length, 1);
  assert.equal((await run()).result, 'failed');
  assert.match(post(db).error, /다시 연결해 주세요/);
  assert.equal(x.requests.length, 1);
});

test('시험 모드에서는 X에 아무것도 보내지 않는다', async (t) => {
  const { db, x, run } = await setup(t, { live: false });
  assert.equal((await run()).result, 'posted');
  assert.equal(x.requests.length, 0);
  assert.equal(post(db).mode, 'test');
  assert.ok(post(db).main_text && post(db).reply_text);
});

test('시험 모드로 바꾸면 못 단 댓글도, 올라갔는지 모르는 글도 이어서 보내지 않는다', async (t) => {
  for (const plan of [['ok', 'drop'], ['drop']]) {
    const { db, x, account, run, publisher } = await setup(t);
    x.plan = plan;
    await run({ delays: [] });
    saveAccount(db, account, { mode: 'test', startedAt: '2026-12-29 07:00' });
    const asked = x.requests.length;
    const through = () => liveThrough(db, { from: '2026-12-29', to: '2026-12-29', off: (time) => time < '2026-12-29 13:00', only: account, deps: { publisher } });
    assert.deepEqual(await through(), []);
    assert.equal(x.requests.length, asked);
    saveAccount(db, account, { mode: 'live' });
    await through();
    assert.equal(x.posts.length, 2, '다시 실제로 올리게 하면 이어서 올린다');
  }
});

test('실제로 올릴 때는 예시 공연을 쓰지 않는다', async (t) => {
  const { db, x, run } = await setup(t);
  db.exec('UPDATE shows SET sample = 1');
  assert.equal((await run()).result, 'posted');
  assert.equal(post(db).kind, 'tip', '공연이 없으면 관람 준비 글을 올린다');
  assert.match(x.posts[0].text, /^🎒 /);
});

test('일정이 3일 넘게 묵었으면 올리지 않는다', async (t) => {
  const { db, x, run } = await setup(t);
  saveSettings(db, { collect: { kopis: { ok: false, at: '2026-12-25T00:00:00Z', count: 40, error: 'KOPIS에 연결하지 못했어요.' } } });
  assert.equal((await run()).result, 'failed');
  assert.match(post(db).error, /게시를 멈췄어요/);
  assert.equal(x.posts.length, 0);
});

test('올리기 직전에 공연이 사라졌으면 다른 공연을 고른다', async (t) => {
  const { db, account, x, run } = await setup(t);
  putAccount(db, { id: account, name: '시험 계정', categories: ['jpop'], times: ['12:00', '18:00'] }, at('2026-12-01 00:00')); // 자리가 넉넉해서 모으지 않고 하나씩 알린다.
  db.exec("UPDATE shows SET checked_at = '2026-12-20T00:00:00Z'");
  const asked = [];
  const show = async (key, id) => {
    asked.push(id);
    if (asked.length === 1) return null;
    const s = db.prepare('SELECT * FROM shows WHERE id = ?').get(id);
    return { id, title: s.title, start: s.start_date, end: s.end_date, venue: s.venue, area: s.area, times: s.times, booking: JSON.parse(s.booking) };
  };
  assert.equal((await run({ deps: { show } })).result, 'posted');
  assert.equal(x.posts.length, 2);
  assert.equal(new Set(asked).size, 2);
  assert.equal(db.prepare('SELECT 1 FROM shows WHERE id = ?').get(asked[0]), undefined);
  assert.deepEqual(JSON.parse(post(db).items), [asked[1]]);
});

test('올리기 직전에 공연장이 바뀌었으면 새 공연장으로 쓴다', async (t) => {
  const { db, account, x, run } = await setup(t);
  putAccount(db, { id: account, name: '시험 계정', categories: ['jpop'], times: ['12:00', '18:00'] }, at('2026-12-01 00:00'));
  db.exec("UPDATE shows SET checked_at = '2026-12-20T00:00:00Z'");
  const show = async (key, id) => {
    const s = db.prepare('SELECT * FROM shows WHERE id = ?').get(id);
    return { id, title: s.title, start: s.start_date, end: s.end_date, venue: '새 공연장', area: s.area, times: s.times, booking: JSON.parse(s.booking) };
  };
  assert.equal((await run({ deps: { show } })).result, 'posted');
  assert.match(x.posts[0].text, /새 공연장/);
});

test('알릴 소식이 없는 정해진 시각은 쉬고, 그 시각은 끝난 것으로 본다', async (t) => {
  const { db, account, x, run } = await setup(t);
  db.exec('DELETE FROM shows');
  const tips = ['seat', 'ticketing', 'winter', 'lightstick', 'opening', 'musical', 'standing', 'classic', 'plan', 'pickup'].map((id) => `tip:${id}`);
  const songs = loadArtists(db).map(({ name }) => `songs:${name}`);
  db.prepare("INSERT INTO hidden (account, headline, items, created_at) VALUES (?, '', ?, '')").run(account, JSON.stringify([...tips, ...songs]));
  assert.equal((await run()).result, 'rested');
  assert.equal(x.requests.length, 0);
  assert.equal(post(db).status, 'rested');
  assert.notEqual(nextWork(db, rulesOf(db, getAccount(db, account)), at('2026-12-29 12:10'))?.slot, SLOT);
  assert.equal((await run()).result, 'busy');
});

test('게시할 차례를 계산한다', async (t) => {
  const { db, account, run } = await setup(t, { live: false });
  const rules = { id: account, times: ['18:00', '12:00'] };
  assert.equal(dueSlot(db, rules, new Date('2026-12-29T02:59:00Z')), null);
  assert.equal(dueSlot(db, rules, NOW), SLOT);
  await run();
  assert.equal(dueSlot(db, rules, new Date('2026-12-29T04:00:00Z')), null);
  assert.equal(dueSlot(db, rules, new Date('2026-12-29T11:00:00Z')), '2026-12-29 18:00');
  assert.equal(dueSlot(db, { ...rules, id: 1 }, NOW), SLOT, '다른 계정은 제 차례가 따로 있다');
  assert.equal(stamp(NOW), SLOT);
});

test('자동 게시를 켜기 전에 지나간 시각은 뒤늦게 올리지 않는다', (t) => {
  const db = tempDb(t);
  const rules = { id: 1, times: ['12:00'] };
  assert.equal(dueSlot(db, { ...rules, startedAt: '2026-12-29 12:30' }, new Date('2026-12-29T04:00:00Z')), null);
  assert.equal(dueSlot(db, { ...rules, startedAt: '2026-12-29 11:00' }, new Date('2026-12-29T04:00:00Z')), SLOT);
});

test('실패한 글을 챙기는 시각은 같은 날 안에서만 잡고, 더 올릴 것이 있는지는 낮 동안 한 시간마다 본다', () => {
  assert.deepEqual(checkTimes({ times: ['12:00'] }), ['13:00', '15:00']);
  assert.deepEqual(checkTimes({ times: ['09:00', '12:00', '22:30'] }), ['10:00', '13:00', '15:00', '23:30']);
  assert.deepEqual(checkTimes({ times: ['23:10'] }), []);
  const hourly = ['09:00', '10:00', '11:00', '13:00', '14:00', '15:00', '16:00', '17:00', '18:00', '19:00', '20:00', '21:00', '22:00'];
  assert.deepEqual(checkTimes({ times: ['12:00'], makeUp: true }), hourly);
  assert.deepEqual(checkTimes({ times: ['12:00'], extra: true }), hourly);
  assert.deepEqual(checkTimes({ times: ['18:30', '07:30'], extra: true }).slice(0, 4), ['08:30', '09:30', '10:30', '11:30']);
});

const AUTO = { id: 1, mode: 'test', x: null, resting: false, times: ['12:00'], startedAt: '2026-12-01 00:00', extra: false, makeUp: true, dailyMax: 5 };
/** 1번 계정이 올렸거나 실패한 글을 적어 둔다. */
function record(db, slot, { status = 'posted', mode = 'test', sentAt = slot, key = null } = {}) {
  const time = at(sentAt).toISOString();
  db.prepare('INSERT INTO posts (account, slot, mode, status, main_id, send_key, created_at, updated_at, posted_at) VALUES (1, ?, ?, ?, ?, ?, ?, ?, ?)')
    .run(slot, mode, status, status === 'failed' ? null : 'id', key, time, time, status === 'failed' ? null : time);
}

test('정해진 시각이 아닌 글은 낮에만, 하루 최대 개수와 앞뒤 글과의 사이를 지켜서 올린다', () => {
  const room = (time, sent = [], more = {}, spread) => hasRoom({ ...AUTO, ...more }, sent.map((s) => (s.length > 5 ? s : `2026-12-29 ${s}`)), at(`2026-12-29 ${time}`), { spread });
  assert.deepEqual(['08:59', '09:00', '22:00', '22:01'].map((time) => room(time)), [false, true, true, false]);
  assert.equal(room('11:00'), true);
  assert.equal(room('11:30'), false, '곧 정해진 시각의 글이 올라간다');
  assert.equal(room('13:00', ['12:01']), true, '앞 글이 올라가는 데 걸린 1분은 봐준다');
  assert.equal(room('13:00', ['12:20']), false);
  assert.equal(room('10:00', ['2026-12-28 22:00', '09:00']), true);
  assert.equal(room('16:00', ['09:00', '10:00', '12:00', '14:00']), true);
  assert.equal(room('17:00', ['09:00', '10:00', '12:00', '14:00', '16:00']), false, '하루 다섯 개를 다 썼다');
  assert.equal(room('11:00', ['09:00'], { dailyMax: 2 }), false, '아직 안 올린 정해진 시각의 자리를 남겨 둔다');
  assert.equal(room('14:00', ['12:00'], {}, true), false, '새 소식은 하루에 고르게 퍼뜨린다');
  assert.equal(room('15:00', ['12:00'], {}, true), true);
  const three = { times: ['09:00', '12:00', '18:00'], dailyMax: 1 };
  assert.deepEqual([room('13:00', ['09:00', '12:00'], three), room('13:00', ['12:00'], three)], [false, true], '최대 개수보다 정해진 시각이 많으면 그 수만큼만 올린다');
});

test('못 올린 글은 지난 7일 안에서, 자동 게시를 켠 뒤의 것만 찾는다', (t) => {
  const db = tempDb(t);
  const missed = (more) => missedSlots(db, { ...AUTO, ...more }, at('2026-12-29 13:00'));
  const day = (d) => `2026-12-${d} 12:00`;
  assert.deepEqual(missed(), [22, 23, 24, 25, 26, 27, 28, 29].map(day));
  assert.deepEqual(missed({ startedAt: '2026-12-27 12:30' }), [28, 29].map(day));
  assert.deepEqual(missed({ startedAt: null }), [], '자동 게시를 켠 적이 없다');
  for (const d of [22, 23, 24]) record(db, day(d));
  for (const d of [25, 26]) record(db, day(d), { status: 'rested' });
  record(db, day(27), { status: 'failed', sentAt: '2026-12-29 11:00' });
  record(db, day(28), { status: 'reply_failed' });
  assert.deepEqual(missed(), [29, 27].map(day), '아직 손대지 않은 것부터. 쉰 시각은 지나가고, 댓글만 빠진 글은 따로 챙긴다');
  assert.equal(missed({ id: 2 }).length, 8, '다른 계정의 글은 보지 않는다');
});

test('지금 할 일은 정해진 시각의 글, 못 올린 글, 새 소식 순서로 고른다', (t) => {
  const db = tempDb(t);
  const work = (time, more) => { const found = nextWork(db, { ...AUTO, startedAt: '2026-12-27 00:00', ...more }, at(`2026-12-29 ${time}`)); return found && `${found.why} ${found.slot}`; };
  record(db, '2026-12-27 12:00');
  assert.equal(work('10:00'), 'missed 2026-12-28 12:00');
  assert.equal(work('10:00', { resting: true }), null, '쉬는 계정은 올리지 않는다');
  assert.equal(work('10:00', { makeUp: false }), null);
  assert.equal(work('10:00', { makeUp: false, extra: true }), 'extra 2026-12-29 10:00');
  assert.equal(work('12:00'), 'time 2026-12-29 12:00');
  assert.equal(work('08:00', { extra: true }), null);
  record(db, '2026-12-29 12:00');
  assert.equal(work('12:30'), null);
  assert.equal(work('13:00'), 'missed 2026-12-28 12:00');
  assert.equal(work('13:00', { mode: 'live' }), null, 'X 계정 연결이 풀렸으면 더 올리지 않는다');
  record(db, '2026-12-28 12:00', { sentAt: '2026-12-29 13:00' });
  assert.equal(work('15:00', { extra: true }), null);
  assert.equal(work('16:00', { extra: true }), 'extra 2026-12-29 16:00');
  record(db, '2026-12-29 16:00', { status: 'failed' });
  assert.equal(work('17:00', { extra: true }), 'extra 2026-12-29 16:00', '실패한 글이 시간마다 늘지 않게 그 자리를 다시 쓴다');
});

test('보내다 끊겨서 올라갔는지 모르는 글은 정해진 시각의 글이 아니어도, 날이 바뀌어도 먼저 확인한다', (t) => {
  const db = tempDb(t);
  const work = (time, more) => { const found = nextWork(db, { ...AUTO, mode: 'live', x: ACCOUNT, startedAt: '2026-12-28 07:00', ...more }, at(`2026-12-29 ${time}`)); return found && `${found.why} ${found.slot}`; };
  record(db, '2026-12-28 21:00', { status: 'failed', mode: 'live', key: 'main-1-1' });
  assert.equal(work('09:00'), 'extra 2026-12-28 21:00');
  assert.equal(work('09:00', { makeUp: false }), 'extra 2026-12-28 21:00');
  assert.equal(work('09:00', { mode: 'test' }), 'missed 2026-12-28 12:00', '시험 모드에서는 실제로 보내던 글을 건드리지 않는다');
  record(db, '2026-12-29 12:00', { status: 'failed', mode: 'live', key: 'main-2-1' });
  assert.equal(work('12:00'), 'time 2026-12-29 12:00');
  assert.equal(work('13:00', { mode: 'test' }), 'missed 2026-12-28 12:00');
  record(db, '2026-12-28 12:00', { status: 'rested' });
  assert.equal(work('13:00', { mode: 'test' }), null);
});

const posts = (db) => db.prepare('SELECT account, slot, kind, topic, items, main_text, posted_at FROM posts ORDER BY posted_at, account').all();

test('노트북이 이틀 꺼져 있었으면 켜진 뒤에 그만큼 더 올리고, 같은 글은 두 번 올리지 않는다', async (t) => {
  const { db, account } = await setup(t, { live: false });
  saveAccount(db, account, { startedAt: '2026-12-28 09:00' });
  const off = (time) => time >= '2026-12-29 00:00' && time < '2026-12-31 10:30';
  const done = await liveThrough(db, { from: '2026-12-28', to: '2027-01-02', off, only: account });
  assert.deepEqual(done, ['28 12:00 정해진 시각 posted', '31 11:00 못 올린 글 posted', '31 12:00 정해진 시각 posted', '31 13:00 못 올린 글 posted', '01 12:00 정해진 시각 posted', '02 12:00 정해진 시각 posted']);
  const sent = posts(db);
  assert.deepEqual(sent.map((p) => p.slot.slice(0, 10)).sort(), ['2026-12-28', '2026-12-29', '2026-12-30', '2026-12-31', '2027-01-01', '2027-01-02']);
  assert.equal(new Set(sent.map((p) => p.topic)).size, sent.length);
  assert.equal(new Set(sent.map((p) => p.main_text)).size, sent.length);
});

test('오래 꺼져 있었어도 하루 최대 개수를 넘기지 않고, 7일이 넘은 것은 올리지 않는다', async (t) => {
  const { db, account } = await setup(t, { live: false });
  saveSettings(db, { dailyMax: 4 });
  saveAccount(db, account, { startedAt: '2026-12-28 09:00' });
  const done = await liveThrough(db, { from: '2027-01-05', to: '2027-01-08', only: account });
  assert.deepEqual(done.map((line) => line.replace(/ \d\d:00/, '').replace(' posted', '')), [
    '05 못 올린 글', '05 못 올린 글', '05 못 올린 글', '05 정해진 시각', '06 못 올린 글', '06 못 올린 글', '06 못 올린 글', '06 정해진 시각', '07 못 올린 글', '07 정해진 시각', '08 정해진 시각',
  ]);
  assert.equal(db.prepare('SELECT COUNT(*) n FROM posts WHERE slot < ?').get('2026-12-29').n, 0);
});

test('새 소식이 있으면 정해진 시각 말고도 올리고, 없으면 흔적을 남기지 않는다', async (t) => {
  const { db, account } = await setup(t, { live: false });
  db.exec('DELETE FROM shows');
  saveSettings(db, { extra: true });
  saveAccount(db, account, { startedAt: '2026-12-29 00:00' });
  const add = db.prepare("INSERT INTO openings (id, site, title, open_at, artist, category, listed_at) VALUES (?, 'YES24', ?, ?, ?, 'idol', '')");
  ['IVE', 'aespa', 'ITZY'].forEach((name, i) => add.run(name, `${name} 콘서트`, `2026-12-30 1${i + 7}:00`, name));
  const done = await liveThrough(db, { from: '2026-12-29', to: '2026-12-30', only: account });
  assert.deepEqual(done.filter((line) => !line.endsWith('nothing')), ['29 09:00 더 올리는 글 posted', '29 12:00 정해진 시각 posted', '30 12:00 정해진 시각 posted']);
  assert.ok(done.some((line) => line.endsWith('nothing')));
  assert.deepEqual(posts(db).map((p) => [p.kind, JSON.parse(p.items).length]), [['open', 1], ['open', 2], ['tip', 1]], '더 올릴 때는 한 건씩, 정해진 시각에는 남은 것을 모아서. 새 소식이 없어서 그만둔 자리는 지운다');
});

test('업로드 예정은 여러 계정이 실제로 올리는 순서와 같다', async (t) => {
  const { db } = await setup(t, { live: false });
  // 여덟 계정에 장르를 돌려주고, 하나는 이틀 전부터 못 올린 글이 있다.
  const rows = [['idol'], ['jpop', 'world'], ['trot'], ['festival', 'subculture'], ['hiphop', 'band'], ['musical', 'play'], ['ballad', 'retro'], ['jazz', 'classic']];
  rows.forEach((categories, i) => saveAccount(db, i + 1, { categories, startedAt: i ? '2026-12-29 07:00' : '2026-12-27 12:30' }));
  saveAccount(db, 9, { categories: [], resting: true });
  saveSettings(db, { extra: true });
  db.prepare("INSERT INTO openings (id, site, title, open_at, artist, category, listed_at) VALUES ('o', 'YES24', '요네즈 켄시 콘서트', '2026-12-31 20:00', '요네즈 켄시', 'jpop', '')").run();
  const now = at('2026-12-29 08:00');
  const rules = Array.from({ length: 8 }, (_, i) => rulesOf(db, getAccount(db, i + 1)));
  const checks = checkTimes({ times: ['12:00', '18:00'], extra: true, makeUp: true });
  const lines = readTopicData(db, rules).map((data) => ({ data, missed: missedSlots(db, data.rules, now) }));
  const plan = planAhead(lines, { now, days: 3, checks });
  await liveThrough(db, { from: '2026-12-29', to: '2026-12-31' });
  assert.deepEqual(plan.filter((p) => p.topic).map((p) => `${p.at} ${p.account} ${p.topic.topic}`), posts(db).filter((p) => p.topic).map((p) => `${stamp(new Date(p.posted_at))} ${p.account} ${p.topic}`));
  assert.deepEqual(plan.filter((p) => !p.topic).map((p) => `${p.at} ${p.account}`), db.prepare("SELECT account, slot FROM posts WHERE status = 'rested' ORDER BY slot, account").all().map((p) => `${p.slot} ${p.account}`));
  assert.deepEqual([plan[0].why, plan[0].account], ['missed', 1]);
  assert.ok(plan.some((p) => p.why === 'extra' && p.topic.kind === 'open' && p.account === 2));
  const tips = plan.filter((p) => p.topic?.kind === 'tip').map((p) => p.topic.topic);
  assert.equal(new Set(tips).size, tips.length, '여러 계정이 같은 관람 준비 글을 올리지 않는다');
});

test('인터넷이 끊겼으면 첫 계정만 기다려 보고, 나머지는 다음 차례로 미룬다', async (t) => {
  const db = tempDb(t);
  db.exec("UPDATE accounts SET started_at = '2026-12-29 07:00'");
  let asked = 0;
  const collect = async () => { asked += 1; throw Object.assign(new Error('인터넷에 연결하지 못했어요.'), { retry: true }); };
  const done = await liveThrough(db, { from: '2026-12-29', to: '2026-12-29', off: (time) => !time.endsWith('12:00'), delays: [1, 1, 1], deps: { collect } });
  assert.equal(done.length, 8);
  assert.ok(done.every((line) => line === '29 12:00 정해진 시각 failed'), done.join());
  assert.equal(asked, 4 + 7 + 1);
});

test('공연 일정을 받지 못했으면 전에 받은 것으로 올리고, 받을 때까지 깨어날 때마다 한 번씩 다시 받는다', async (t) => {
  const db = tempDb(t);
  loadSamples(db, NOW);
  db.exec("UPDATE accounts SET started_at = '2026-12-29 07:00'");
  const asked = [];
  const collect = async ({ now, shows }) => {
    if (!shows) return;
    const time = stamp(now).slice(11);
    asked.push(time);
    saveSettings(db, { collect: { kopis: time < '15:00' ? { ok: false, error: 'KOPIS에 연결하지 못했어요.', failedAt: now.toISOString() } : { ok: true, at: now.toISOString() } } });
  };
  const done = await liveThrough(db, { from: '2026-12-29', to: '2026-12-29', deps: { collect } });
  assert.deepEqual(asked, ['09:00', '10:00', '11:00', '12:00', '13:00', '14:00', '15:00', '18:00', '21:00']);
  assert.deepEqual(done.filter((line) => line.endsWith('posted')).length, 10);
});

test('올릴 글이 없는 시각에도 세 시간마다 일정을 새로 받는다', async (t) => {
  const db = tempDb(t);
  const asked = [];
  const collect = async ({ now, shows }) => { if (shows) { asked.push(stamp(now).slice(11)); saveSettings(db, { collect: { kopis: { ok: true, at: now.toISOString() } } }); } };
  await liveThrough(db, { from: '2026-12-29', to: '2026-12-29', deps: { collect } });
  assert.deepEqual(asked, ['09:00', '12:00', '15:00', '18:00', '21:00']);
});

test('도중에 PC가 꺼지면 멈춘 단계를 남기고, 다음 실행이 이어서 올린다', async (t) => {
  const { db, account, x, run } = await setup(t);
  const earlier = new Date(NOW.getTime() - 3600000).toISOString();
  const steps = JSON.stringify([{ id: 'collect', state: 'running', note: '' }]);
  db.prepare("INSERT INTO posts (account, slot, mode, status, steps, created_at, updated_at) VALUES (?, ?, 'live', 'running', ?, ?, ?)").run(account, SLOT, steps, earlier, earlier);
  closeStopped(db, NOW);
  assert.equal(post(db).status, 'failed');
  assert.equal(JSON.parse(post(db).steps)[0].state, 'failed');
  assert.equal((await run()).result, 'posted');
  assert.equal(x.posts.length, 2);
});
