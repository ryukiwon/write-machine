// 글이 안 올라갔을 때 Windows 알림에 적는 말. 알림을 실제로 띄우지는 않는다.
import assert from 'node:assert/strict';
import test from 'node:test';
import { loadAccounts, saveAccount } from '../src/accounts.js';
import { saveSettings } from '../src/db.js';
import { troubleNews } from '../src/notify.js';
import { powershell, quote } from '../src/powershell.js';
import { runRound } from '../src/round.js';
import { fromKst } from '../src/time.js';
import { tempDb } from './helpers.js';

test('올라가지 않은 글을 알리고, 같은 글을 다시 올리다 또 실패하면 알리지 않는다', async (t) => {
  const db = tempDb(t);
  loadAccounts(db).forEach(({ id }, i) => saveAccount(db, id, { mode: 'live', startedAt: '2026-12-29 11:00', resting: i > 1 }));
  const deps = { publisher: () => ({}), collect: async () => {}, show: async () => null };
  const news = async (time) => troubleNews(db, await runRound({ db, secrets: () => ({}), log: () => {}, now: () => fromKst(time), delays: [], deps }), fromKst(time));
  const told = { title: '글 2개가 올라가지 않았어요', body: '아이돌, J-POP·해외 내한. 계정 연결이 풀려서 올리지 않았어요. 설정에서 다시 연결해 주세요.' };
  assert.deepEqual(await news('2026-12-29 12:00'), told);
  assert.equal(await news('2026-12-29 13:00'), null);
  assert.deepEqual(await news('2026-12-30 12:00'), told, '다음 글도 실패하면 다시 알린다');
});

test('무엇이 어떻게 됐는지 알리고, 실제로 올리는 글을 먼저 알린다', (t) => {
  const db = tempDb(t);
  const fail = (account, more) => ({ account, mode: 'live', result: 'failed', error: new Error('X에 충전한 크레딧이 없어요.'), again: false, ...more });
  const say = (...failures) => troubleNews(db, failures);
  assert.equal(say(), null);
  assert.deepEqual(say(fail('아이돌')), { title: '‘아이돌’ 글이 올라가지 않았어요', body: 'X에 충전한 크레딧이 없어요.' });
  assert.equal(say(fail('아이돌', { result: 'reply_failed' })).title, '‘아이돌’ 글에 댓글을 달지 못했어요');
  const partly = { result: 'reply_failed', error: Object.assign(new Error('Threads가 잠시 불안정해요.'), { missing: ['Threads'] }) };
  assert.equal(say(fail('아이돌', partly)).title, '‘아이돌’ 글이 Threads에는 올라가지 않았어요');
  assert.equal(say(fail('아이돌', partly), fail('트로트', partly)).title, '글 2개가 Threads에는 올라가지 않았어요');
  assert.equal(say(fail('아이돌', { result: 'reply_failed' }), fail('트로트')).title, '‘트로트’ 글이 올라가지 않았어요');
  assert.equal(say(fail('아이돌', { mode: 'test' })).title, '‘아이돌’ 시험 글을 만들지 못했어요');
  assert.equal(say(fail('아이돌', { mode: 'test' }), fail('트로트')).title, '‘트로트’ 글이 올라가지 않았어요');
  const error = Object.assign(new Error('X에 연결하지 못했어요. 인터넷 연결을 확인해 주세요.'), { retry: true });
  assert.deepEqual(say(...['아이돌', '트로트', '클래식·재즈'].map((name) => fail(name, { error }))), {
    title: '글 3개가 올라가지 않았어요', body: '아이돌, 트로트 외 1개 계정. X에 연결하지 못했어요. 인터넷 연결을 확인해 주세요. 나중에 다시 해 볼게요.',
  });
});

test('알림에 적는 ‘ ’에서 글이 끊기지 않는다', { skip: process.platform !== 'win32' }, async () => {
  const text = "‘J-POP·해외 내한’ 시험 글을 '만들지' 못했어요";
  assert.equal(await powershell(`Write-Output ${quote(text)}`), text);
});

test('하루 넘게 새 일정을 받지 못하면 한 번만 알린다', (t) => {
  const db = tempDb(t);
  const say = (time) => troubleNews(db, [], fromKst(time));
  const kopis = (more) => saveSettings(db, { collect: { kopis: { ok: false, at: fromKst('2026-12-29 12:00').toISOString(), error: 'KOPIS에 등록되지 않은 키예요.', ...more } } });
  kopis();
  assert.equal(say('2026-12-29 18:00'), null);
  assert.deepEqual(say('2026-12-30 12:00'), { title: '하루 넘게 새 공연 일정을 받지 못했어요', body: 'KOPIS에 등록되지 않은 키예요. 사흘이 지나면 실제 글을 멈춰요.' });
  assert.equal(say('2026-12-30 18:00'), null);
  kopis({ ok: true, at: fromKst('2026-12-31 12:00').toISOString() });
  assert.equal(say('2027-01-05 12:00'), null, '받은 지 오래됐어도 실패한 적이 없으면 알리지 않는다');
  kopis({ at: fromKst('2026-12-31 12:00').toISOString() });
  assert.equal(say('2027-01-01 12:00').title, '하루 넘게 새 공연 일정을 받지 못했어요', '다시 받은 뒤에 또 끊기면 다시 알린다');
});
