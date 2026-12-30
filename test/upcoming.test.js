// 계정과 업로드 예정. 미리 본 글이 정말 그대로 올라가는지, 사람이 바꾼 것을 지키는지 본다.
import assert from 'node:assert/strict';
import test from 'node:test';
import { accountNames, allTimes, getAccount, loadAccounts, putAccount, removeAccount, saveAccount } from '../src/accounts.js';
import { loadSamples } from '../src/collect.js';
import { saveSettings } from '../src/db.js';
import { UserError } from '../src/errors.js';
import { GENRES } from '../src/genres.js';
import { getPin, loadHidden, loadPins, setPin, unhide } from '../src/pins.js';
import { addLink } from '../src/products.js';
import { fromKst } from '../src/time.js';
import { backToRule, cardAt, chooseFor, editFor, hideAt, moveTo, readUpcoming, restAt, topicChoices, writeFor } from '../src/upcoming.js';
import { liveThrough, tempDb } from './helpers.js';

const now = fromKst('2026-12-29 08:00');
const NOON = (day) => `2026-12-${day} 12:00`;
const JPOP = 2;

test('처음 여덟 계정이 모든 장르를 하나씩 나눠 맡고, 새 계정이 맡은 장르는 전에 맡던 계정에서 빠진다', (t) => {
  const db = tempDb(t);
  const accounts = loadAccounts(db);
  assert.equal(accounts.length, 8);
  assert.deepEqual(accounts.flatMap((a) => a.categories).sort(), Object.keys(GENRES).sort());
  assert.deepEqual(allTimes(accounts), ['12:00', '18:00']);
  assert.ok(accounts.every((a) => a.mode === 'test' && !a.x));
  const id = putAccount(db, { name: '힙합', categories: ['hiphop'], times: ['20:00', '09:00'] }, now);
  assert.deepEqual([getAccount(db, id).times, getAccount(db, id).startedAt], [['09:00', '20:00'], '2026-12-29 08:00']);
  assert.deepEqual(getAccount(db, 5).categories, ['band']);
  saveAccount(db, id, { resting: true });
  assert.deepEqual(allTimes(loadAccounts(db)), ['12:00', '18:00'], '쉬는 계정의 시각은 챙기지 않는다');
});

test('게시 시각을 바꾸면 정해 둔 글을 새 시각으로 옮기고, 지나간 시각의 글은 뒤늦게 올리지 않는다', (t) => {
  const db = tempDb(t);
  const save = (times) => putAccount(db, { id: 7, name: '발라드', categories: ['ballad', 'retro'], times }, now);
  save(['12:00', '18:00']);
  const started = getAccount(db, 7).startedAt;
  setPin(db, 7, NOON(30), { kind: 'rest' });
  setPin(db, 7, '2026-12-30 18:00', { kind: 'show', items: ['A'] });
  setPin(db, 7, NOON(31), { kind: 'show', items: ['B'] });
  save(['12:00', '20:30']);
  assert.deepEqual(loadPins(db, 7).map((p) => `${p.slot} ${p.kind}`), [`${NOON(30)} rest`, '2026-12-30 20:30 show', `${NOON(31)} show`]);
  assert.notEqual(getAccount(db, 7).startedAt, started);
  save(['09:00']);
  assert.deepEqual(loadPins(db, 7).map((p) => `${p.slot} ${p.kind}`), ['2026-12-30 09:00 rest', '2026-12-31 09:00 show'], '하루 한 번으로 줄이면 그날의 앞엣것만 남긴다');
});

test('계정을 지워도 올린 글에는 이름이 남고, 정해 둔 것은 함께 지운다', (t) => {
  const db = tempDb(t);
  setPin(db, 3, NOON(30), { kind: 'rest' });
  removeAccount(db, 3);
  assert.equal(getAccount(db, 3), null);
  assert.equal(loadAccounts(db).some((a) => a.categories.includes('trot')), false);
  assert.equal(accountNames(db)[3], '트로트');
  assert.deepEqual(loadPins(db, 3), []);
});

/** 예시 공연으로 채운 여덟 계정 */
function setup(t) {
  const db = tempDb(t);
  loadSamples(db, now);
  db.exec("UPDATE accounts SET started_at = '2026-12-29 07:00'");
  const upcoming = () => readUpcoming(db, { now }).entries;
  const slotOf = (account, slot) => upcoming().find((e) => e.account === account && e.slot === slot);
  return { db, upcoming, slotOf };
}
const at = (account, slot, more) => ({ account, slot, ...more });

test('업로드 예정에는 두 주 동안의 글이 시각 순서로 나오고, 소식은 한 번씩만 맡은 계정에 나온다', (t) => {
  const { db, upcoming } = setup(t);
  saveAccount(db, 3, { resting: true });
  const entries = upcoming();
  assert.equal(entries.length, 14 * (5 + 2 * 2), '쉬는 계정은 빼고, 두 계정은 하루에 두 번');
  assert.deepEqual(entries.map((e) => e.at), entries.map((e) => e.at).toSorted());
  const items = entries.flatMap((e) => e.post?.items ?? []);
  assert.equal(new Set(items).size, items.length);
  for (const { account, post } of entries) if (post?.category) assert.ok(getAccount(db, account).categories.includes(post.category));
  assert.ok(entries.every((e) => e.how === null && !e.pinned));
});

test('고르고, 고치고, 직접 쓰고, 쉬기로 한 대로 올라간다', async (t) => {
  const { db, upcoming, slotOf } = setup(t);
  addLink(db, { name: '망원경', url: 'https://link.coupang.com/a/two' });
  const later = topicChoices(db, at(JPOP, NOON(29)), { now }).findLast((topic) => topic.kind === 'show');
  assert.ok(later.planned > NOON(31), '더 뒤에 올라가기로 한 글을 당겨 온다');
  chooseFor(db, at(JPOP, NOON(29), later), { now });
  const { key, main } = slotOf(JPOP, NOON(30)).post;
  editFor(db, at(JPOP, NOON(30), { key, text: `${main.split('\n').slice(0, -1).join('\n')}\n꼭 가 보세요` }), { now });
  writeFor(db, at(JPOP, NOON(31), { text: '  직접 쓴 글\r\n둘째 줄 ' }), { now });
  restAt(db, at(1, NOON(30)), { now });
  const plan = upcoming().filter((e) => e.slot < '2027');
  assert.deepEqual(plan.filter((e) => e.pinned).map((e) => [e.account, e.slot.slice(8, 10), e.how, e.post?.main.split('\n').at(-1) ?? null, Boolean(e.post?.reply)]), [
    [JPOP, '29', 'topic', later.main.split('\n').at(-1), true], [1, '30', 'rest', null, false], [JPOP, '30', 'edited', '꼭 가 보세요', true], [JPOP, '31', 'text', '둘째 줄', false],
  ]);
  await liveThrough(db, { from: '2026-12-29', to: '2026-12-31' });
  const sent = db.prepare('SELECT account, slot, main_text, reply_text FROM posts ORDER BY slot, account').all();
  assert.deepEqual(sent.map((p) => ({ ...p })), plan.map(({ account, slot, post }) => ({ account, slot, main_text: post?.main ?? null, reply_text: post?.reply ?? null })), '예정에서 본 글이 그대로 올라간다');
  assert.deepEqual([...loadPins(db, 1), ...loadPins(db, JPOP)], [], '올린 뒤에는 정해 둔 것을 지운다');
});

test('앞으로 올릴 글의 그림을 미리 보여 주고, 그림을 끄면 보여 주지 않는다', (t) => {
  const { db, upcoming } = setup(t);
  saveSettings(db, { pictures: true });
  const posts = upcoming().map((e) => e.post).filter(Boolean);
  const asked = (card) => Object.fromEntries(new URL(card, 'http://127.0.0.1').searchParams);
  assert.ok(posts.length > 20 && posts.every((post) => post.card.startsWith('/card?')));
  for (const { card, headline } of posts) assert.ok(cardAt(db, asked(card)).name, headline);
  assert.throws(() => cardAt(db, { ...asked(posts[0].card), kind: 'constructor' }), UserError);
  assert.throws(() => cardAt(db, { ...asked(posts[0].card), items: '["없는 공연"]' }), UserError);
  saveSettings(db, { pictures: false });
  assert.ok(upcoming().every((e) => !e.post?.card));
});

test('다른 시각으로 옮기면 그 시각에 정해 둔 것과 바꾸고, 날짜가 바뀌면 틀리는 문구는 뺀다', (t) => {
  const { db, slotOf } = setup(t);
  const first = slotOf(1, NOON(29)).post;
  const move = (slot, to) => moveTo(db, at(1, slot, { key: slotOf(1, slot).post.key, to }), { now });
  assert.deepEqual(move(NOON(29), NOON(31)), { dropped: false });
  assert.equal(slotOf(1, NOON(31)).post.key, first.key);
  assert.notEqual(slotOf(1, NOON(29)).post.key, first.key, '비운 시각은 규칙대로 다시 고른다');

  writeFor(db, at(1, NOON(29), { text: '언제 올려도 되는 글' }), { now });
  assert.deepEqual(move(NOON(29), NOON(31)), { dropped: false });
  assert.deepEqual([slotOf(1, NOON(29)).post.key, slotOf(1, NOON(31)).post.main], [first.key, '언제 올려도 되는 글']);

  editFor(db, at(1, NOON(29), { key: first.key, text: '이 공연은 D-3이에요' }), { now });
  assert.deepEqual(move(NOON(29), NOON(30)), { dropped: true });
  assert.deepEqual([slotOf(1, NOON(30)).post.key, slotOf(1, NOON(30)).how], [first.key, 'topic']);
});

test('올리지 않기로 한 글은 다시 고르지 않고, 되돌리면 다시 고른다', (t) => {
  const { db, upcoming, slotOf } = setup(t);
  const { key, items } = slotOf(1, NOON(29)).post;
  const has = () => upcoming().some((e) => e.post?.items.some((item) => items.includes(item)));
  hideAt(db, at(1, NOON(29), { key }), { now });
  assert.equal(has(), false);
  assert.deepEqual(loadHidden(db).map((h) => h.items), [items]);
  unhide(db, loadHidden(db)[0].id);
  assert.equal(slotOf(1, NOON(29)).post.key, key);
  restAt(db, at(1, NOON(29)), { now });
  backToRule(db, at(1, NOON(29)));
  assert.deepEqual([getPin(db, 1, NOON(29)), slotOf(1, NOON(29)).post.key], [null, key]);
});

test('바꿀 수 없는 것은 까닭을 알려 준다', (t) => {
  const { db, slotOf } = setup(t);
  const { key } = slotOf(1, NOON(30)).post;
  const refuses = (work, message) => assert.throws(work, (error) => error instanceof UserError && message.test(error.message), String(message));
  for (const slot of [NOON(28), '2026-12-30 13:00', '2027-01-12 12:00', '엉뚱한 말']) refuses(() => restAt(db, at(1, slot), { now }), /바꿀 수 없어요/);
  refuses(() => restAt(db, at(99, NOON(30)), { now }), /계정을 찾지 못했어요/);
  const write = (text) => () => writeFor(db, at(1, NOON(30), { text }), { now });
  refuses(write('  '), /글을 적어 주세요/);
  refuses(write('가'.repeat(141)), /글이 2자 넘쳐요/);
  refuses(write('예매는 example.com에서'), /링크를 넣지 않아요/);
  refuses(() => editFor(db, at(1, NOON(30), { key: '다른 글', text: '고친 글' }), { now }), /예정이 바뀌었어요/);
  refuses(() => moveTo(db, at(1, NOON(30), { key, to: NOON(30) }), { now }), /다른 시각/);
  refuses(() => chooseFor(db, at(1, NOON(30), { kind: 'show', items: ['없는 공연'] }), { now }), /지난 소식/);
  saveAccount(db, 1, { resting: true });
  refuses(() => restAt(db, at(1, NOON(30)), { now }), /쉬는 계정/);
  assert.deepEqual(loadPins(db, 1), []);
});
