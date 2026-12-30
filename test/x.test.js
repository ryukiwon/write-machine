// X 공식 API로 연결하고 올리는 길. 진짜 X에는 접속하지 않는다.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import test from 'node:test';
import { askPermission, connectAccount, createX } from '../src/platforms/x.js';
import { ACCOUNT, KEYS, fakeX } from './helpers.js';

const BACK = 'http://127.0.0.1:4310/x/callback';
const TWO_HOURS = 7200000;

test('승인을 부탁하는 주소에 돌아올 곳과 권한, 본인 확인 값을 담는다', () => {
  const { state, verifier, url } = askPermission(KEYS, BACK);
  const { origin, pathname, searchParams: query } = new URL(url);
  assert.equal(origin + pathname, 'https://x.com/i/oauth2/authorize');
  assert.deepEqual([query.get('response_type'), query.get('client_id'), query.get('redirect_uri'), query.get('state')], ['code', 'client', BACK, state]);
  assert.deepEqual(query.get('scope').split(' ').sort(), ['media', 'offline.access', 'tweet.read', 'tweet.write', 'users.read']);
  assert.deepEqual([query.get('code_challenge_method'), query.get('code_challenge')], ['S256', createHash('sha256').update(verifier).digest('base64url')]);
  assert.match(verifier, /^[\w-]{43,128}$/);
  assert.equal(url.includes('+'), false, '빈칸을 +로 적으면 X가 권한을 읽지 못한다');
  assert.notEqual(askPermission(KEYS, BACK).state, state);
});

test('승인하고 돌아오면 토큰과 계정을 받는다', async (t) => {
  const x = await fakeX(t);
  const connect = (app, code) => connectAccount(app, { code, verifier: 'verifier', back: BACK }, { base: x.base, now: () => 1000 });
  assert.deepEqual(await connect(KEYS, 'good'), { token: { access: 'access-2', refresh: 'refresh-2', until: 1000 + TWO_HOURS }, x: ACCOUNT });
  const [asked] = x.requests;
  assert.deepEqual(asked.body, { grant_type: 'authorization_code', code: 'good', redirect_uri: BACK, code_verifier: 'verifier' });
  assert.equal(asked.headers.authorization, `Basic ${Buffer.from('client:secret').toString('base64')}`);

  await connect({ xClientId: 'client' }, 'good');
  const plain = x.requests.at(-2);
  assert.deepEqual([plain.body.client_id, plain.headers.authorization], ['client', undefined], '비밀 값이 없는 앱은 이름만 보낸다');
  await assert.rejects(connect(KEYS, 'late'), { message: /연결을 마치지 못했어요/ });
});

test('토큰은 끝나기 전에 새로 받아 바로 저장하고, 그래도 막히면 한 번만 다시 받는다', async (t) => {
  const x = await fakeX(t);
  const saved = [];
  const api = createX(KEYS, { ...x.token, until: Date.now() + 30000 }, { base: x.base, letSave: 0, save: (token) => saved.push(token.refresh) });
  await api.post({ text: '하나' });
  await api.post({ text: '둘' });
  assert.deepEqual(saved, ['refresh-2'], '아직 쓸 수 있는 토큰은 그대로 쓴다');
  x.token.access = '다른 곳에서 바뀐 토큰';
  await api.post({ text: '셋' });
  assert.deepEqual(saved, ['refresh-2', 'refresh-3']);
  x.token = { access: '끊긴 연결', refresh: '끊긴 연결' };
  await assert.rejects(api.post({ text: '넷' }), { reconnect: true, unsent: true, message: /연결이 풀렸어요/ });
  assert.deepEqual(x.posts.map((p) => p.text), ['하나', '둘', '셋']);
});

test('자동 실행과 대시보드가 겹쳐서 다른 쪽이 토큰을 먼저 바꿨으면, 연결을 끊지 않고 그 토큰을 이어서 쓴다', async (t) => {
  const x = await fakeX(t);
  let kept = { ...x.token, until: Date.now() }; // 두 쪽이 함께 보는 저장된 토큰. 이미 끝났다.
  const open = () => createX(KEYS, kept, { base: x.base, save: (token) => { kept = token; }, saved: () => kept, letSave: 50 });
  const asked = () => x.requests.filter((r) => r.url === '/2/oauth2/token').length;

  const [one, two] = [open(), open()];
  assert.deepEqual(await Promise.all([one.me(), two.me()]), [ACCOUNT, ACCOUNT], '한꺼번에 바꾸다 거절당한 쪽도 이어서 쓴다');
  assert.deepEqual([asked(), kept.refresh], [2, 'refresh-2']);

  const late = open();
  kept = { ...kept, until: Date.now() };
  const early = open();
  await early.me();
  x.token.access = 'access-3-again';
  kept = { ...kept, access: x.token.access };
  assert.deepEqual(await late.me(), ACCOUNT, '막힌 뒤에 보니 새 토큰이 있으면 새로 받지 않는다');
  assert.deepEqual([asked(), kept.refresh], [3, 'refresh-3']);
});
