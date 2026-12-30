import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { join } from 'node:path';
import test from 'node:test';
import { loadArtists } from '../src/artists.js';
import { getSettings } from '../src/db.js';
import { quote } from '../src/powershell.js';
import { addLink, checkCoupang, fillFromCoupang, platformOf, toMyLink } from '../src/products.js';
import { filledGroups, loadSecrets, saveSecrets, saveThreadsToken, saveXToken } from '../src/secrets.js';
import { coupangAuth, coupangLink, searchCoupang } from '../src/shops/coupang.js';
import { createToss, myAddress } from '../src/shops/toss.js';
import { fakeApi, tempDb, tempDir } from './helpers.js';

const NOW = new Date('2026-12-28T01:02:03.456Z');
const COUPANG = { coupangAccessKey: 'ak', coupangSecretKey: 'sk' };
const TOSS = { tossAccessKey: 'id', tossSecretKey: 'secret', tossPublisherId: '550e8400-e29b-41d4-a716-446655440000' };
const HERE = async () => '203.0.113.10';

test('내 제휴 링크와 일반 상품 주소를 구별한다', () => {
  for (const url of ['https://link.coupang.com/a/abc', 'https://coupa.ng/abc']) assert.equal(platformOf(url), 'coupang', url);
  for (const url of ['https://toss.im/_m/abc', 'https://toss.shopping/_m/abc', 'https://toss.shopping/t/9?k=6f1c&referrer=affiliate']) assert.equal(platformOf(url), 'toss', url);
  for (const url of ['https://www.coupang.com/vp/products/1', 'https://toss.shopping/t/1', 'https://nottoss.im/_m/abc', 'https://toss.im.example.com/', '글자']) assert.equal(platformOf(url), null, url);
});

test('토스에서 복사한 글을 통째로 붙여 넣어도 링크만 골라 등록한다', async (t) => {
  const db = tempDb(t);
  const copied = '이 콘텐츠는 토스쇼핑 쉐어링크 활동의 일환으로, 링크를 통한 구매가 발생하면 일정 수수료를 지급받습니다.\n콘서트 망원경\nhttps://toss.im/_m/abcDE';
  for (const text of [copied, copied.replaceAll('\n', ''), `${copied}\n고마워요`]) {
    assert.deepEqual(await toMyLink(text), { url: 'https://toss.im/_m/abcDE', platform: 'toss' });
  }
  addLink(db, { name: ' 콘서트 망원경 ', artist: '', ...await toMyLink(copied) });
  assert.deepEqual({ ...db.prepare('SELECT name, url, platform, artist FROM links').get() }, { name: '콘서트 망원경', url: 'https://toss.im/_m/abcDE', platform: 'toss', artist: null });
  assert.throws(() => addLink(db, { name: '또', url: 'https://toss.im/_m/abcDE' }), /이미 등록/);
  assert.throws(() => addLink(db, { name: ' ', url: 'https://toss.im/_m/other' }), /상품 이름/);
});

test('일반 상품 주소는 연결한 곳에서만 내 링크로 바꾼다', async () => {
  const asked = [];
  const make = {
    coupang: async (url) => { asked.push(url); return 'https://coupa.ng/mine'; },
    toss: async (id) => { asked.push(id); return 'https://toss.im/_m/mine'; },
  };
  assert.deepEqual(await toMyLink('https://www.coupang.com/vp/products/8370732873?itemId=24&q=%EB%A7%9D%EC%9B%90%EA%B2%BD&vendorItemId=91&sourceType=search', make), { url: 'https://coupa.ng/mine', platform: 'coupang' });
  await toMyLink('https://m.coupang.com/vm/products/123', make);
  assert.deepEqual(await toMyLink(' https://toss.shopping/t/56322313?utm=1 ', make), { url: 'https://toss.im/_m/mine', platform: 'toss' });
  assert.deepEqual(asked, ['https://www.coupang.com/vp/products/8370732873?itemId=24&vendorItemId=91', 'https://www.coupang.com/vp/products/123', 56322313]);

  await assert.rejects(toMyLink('https://www.coupang.com/vp/products/1'), /쿠팡 파트너스에서 만든 링크를 넣거나, 설정에서 쿠팡을 연결/);
  await assert.rejects(toMyLink('https://toss.shopping/t/1', { coupang: make.coupang }), /토스 쉐어링크로 만든 링크를 넣거나, 설정에서 토스를 연결/);
  await assert.rejects(toMyLink('https://www.coupang.com/np/search?q=1', make), /상품 하나를 연 화면/);
  await assert.rejects(toMyLink('https://toss.shopping/s/home', make), /상품 하나를 연 화면/);
  await assert.rejects(toMyLink('https://www.11st.co.kr/products/1', make), /쿠팡이나 토스쇼핑/);
  await assert.rejects(toMyLink('콘서트 망원경', make), /https:\/\//);
  assert.equal(asked.length, 3);
});

test('쿠팡 상품 주소를 서명해서 보내고 짧은 내 링크를 받는다', async (t) => {
  const db = tempDb(t);
  const api = await fakeApi(t, ({ json }) => ({ body: { rCode: '0', rMessage: '', data: json.coupangUrls.map((originalUrl) => ({ originalUrl, shortenUrl: 'https://coupa.ng/bgQjht' })) } }));
  const url = 'https://www.coupang.com/vp/products/1';
  assert.equal(await coupangLink(db, url, { keys: COUPANG, now: NOW, base: api.base }), 'https://coupa.ng/bgQjht');
  const [sent] = api.requests;
  const path = '/v2/providers/affiliate_open_api/apis/openapi/v1/deeplink';
  assert.equal(`${sent.method} ${sent.url}`, `POST ${path}`);
  assert.deepEqual(sent.json, { coupangUrls: [url] });
  assert.equal(sent.headers['content-type'], 'application/json');
  assert.equal(sent.headers.authorization, coupangAuth({ method: 'POST', path, query: '', keys: COUPANG, now: NOW }));
  assert.match(sent.headers.authorization, /^CEA algorithm=HmacSHA256, access-key=ak, signed-date=261228T010203Z, signature=[0-9a-f]{64}$/);
});

test('쿠팡이 거절하면 이유를 알려 준다', async (t) => {
  const db = tempDb(t);
  const answers = [
    { status: 401, body: { code: 'ERROR', message: 'Specified key is not registered.' } },
    { body: { rCode: '400', rMessage: 'url convert failed', data: null } },
    { body: { rCode: '0', rMessage: '', data: [] } },
    { status: 500, body: 'oops' },
  ];
  const api = await fakeApi(t, () => answers.shift());
  const ask = () => coupangLink(db, 'https://www.coupang.com/vp/products/1', { keys: COUPANG, now: NOW, base: api.base });
  await assert.rejects(ask(), /키가 맞지 않아요/);
  await assert.rejects(ask(), /바꿔 주지 않아요 \(url convert failed\)\. .*다른 상품을 골라 주세요\.$/);
  await assert.rejects(ask(), /바꿔 주지 않아요 \(링크 없음\)/);
  await assert.rejects(ask(), /오류를 돌려줬어요 \(500\)/);
});

test('쿠팡 한도에 닿으면 멈추고, 못 찾아본 것을 찾아봤다고 적지 않는다', async (t) => {
  const db = tempDb(t);
  const api = await fakeApi(t, ({ method }) => ({ body: { rCode: '0', data: method === 'GET' ? { productData: [] } : [{ shortenUrl: 'https://coupa.ng/a' }] } }));
  const options = { keys: COUPANG, now: NOW, base: api.base };
  for (let i = 0; i < 8; i += 1) await searchCoupang(db, '망원경', options);
  await assert.rejects(searchCoupang(db, '망원경', options), /한 시간에 8번까지만/);
  await assert.rejects(checkCoupang(db, COUPANG, options), /한 시간에 8번까지만/, '확인하지 못한 키를 맞다고 하지 않는다');
  const artist = loadArtists(db).find((a) => a.name === 'IVE');
  await assert.rejects(fillFromCoupang(db, { artist, ...options }), /한 시간에 8번까지만/);
  assert.equal(getSettings(db).coupangSearched, undefined);
  assert.equal(api.requests.length, 8);

  for (let i = 0; i < 40; i += 1) await coupangLink(db, 'https://www.coupang.com/vp/products/1', options);
  await assert.rejects(coupangLink(db, 'https://www.coupang.com/vp/products/1', options), /한 시간에 40번까지만/);
  const later = { ...options, now: new Date(NOW.getTime() + 61 * 60000) };
  assert.equal(await coupangLink(db, 'https://www.coupang.com/vp/products/1', later), 'https://coupa.ng/a');
  await searchCoupang(db, '망원경', later);
});

/** 토큰을 내주고, 받은 토큰이 맞을 때만 plan에 적힌 대로 답하는 가짜 토스 */
async function fakeToss(t, plan = []) {
  const toss = { issued: 0, plan };
  const api = await fakeApi(t, ({ url, headers, text }) => {
    if (url === '/token') {
      if (new URLSearchParams(text).get('client_secret') !== TOSS.tossSecretKey) return { status: 401, body: { error: 'invalid_client' } };
      toss.issued += 1;
      return { body: { access_token: `token-${toss.issued}`, scope: 'sharelink:read sharelink:write', token_type: 'Bearer', expires_in: 31535999 } };
    }
    if (headers.authorization !== `Bearer token-${toss.issued}`) return { status: 401, body: '잘못된 요청입니다(2).' };
    return toss.plan.shift() ?? { body: { resultType: 'SUCCESS', success: url === '/links' ? { shortUrl: 'https://toss.im/_m/abcDE' } : { status: 'ok' } } };
  });
  const connect = (keys, options = {}) => createToss(keys, { base: api.base, login: `${api.base}/token`, address: HERE, now: () => NOW, ...options });
  return Object.assign(toss, { api, connect });
}
const fail = (error) => ({ body: { resultType: 'FAIL', error } });

test('토스 상품 번호를 내 링크로 바꾸고, 받은 토큰은 보관했다가 다시 쓴다', async (t) => {
  const { api, connect } = await fakeToss(t);
  const dir = tempDir(t);
  saveSecrets(TOSS, dir);
  const open = () => connect(loadSecrets(dir), { save: (token) => saveSecrets(token, dir) });
  assert.equal(await open().link(56322313), 'https://toss.im/_m/abcDE');
  assert.equal(await open().link(56322313), 'https://toss.im/_m/abcDE');

  assert.deepEqual(api.requests.map((r) => `${r.method} ${r.url}`), ['POST /token', 'POST /links', 'POST /links']);
  const [login, made] = api.requests;
  assert.match(login.headers['content-type'], /^application\/x-www-form-urlencoded/);
  assert.deepEqual(Object.fromEntries(new URLSearchParams(login.text)), { grant_type: 'client_credentials', client_id: 'id', client_secret: 'secret', scope: 'sharelink:read sharelink:write' });
  assert.deepEqual(made.json, { landingType: 'PRODUCT', tacaId: 56322313, publisherId: TOSS.tossPublisherId });
  const kept = loadSecrets(dir);
  assert.deepEqual([kept.tossToken, kept.tossTokenUntil.slice(0, 10)], ['token-1', '2027-12-28']);
  assert.equal(filledGroups(kept).toss, true);
  assert.equal(filledGroups({ tossAccessKey: 'id', tossSecretKey: 's' }).toss, false);
});

test('끝났거나 막힌 토스 토큰은 한 번만 새로 받는다', async (t) => {
  const toss = await fakeToss(t);
  const saved = [];
  const save = (token) => saved.push(token.tossToken);
  await toss.connect({ ...TOSS, tossToken: 'old', tossTokenUntil: '2026-12-28T12:00:00.000Z' }, { save }).link(1);
  assert.deepEqual(toss.api.requests.map((r) => r.url), ['/token', '/links'], '하루 안에 끝나는 토큰은 쓰지 않는다');
  await toss.connect({ ...TOSS, tossToken: 'revoked', tossTokenUntil: '2027-12-01T00:00:00.000Z' }, { save }).link(1);
  assert.deepEqual(toss.api.requests.slice(2).map((r) => r.url), ['/links', '/token', '/links']);
  assert.deepEqual(saved, ['token-1', 'token-2']);

  toss.plan.push({ status: 401, body: '잘못된 요청입니다(2).' });
  await assert.rejects(toss.connect(TOSS).link(1), /다시 연결해 주세요/);
  assert.equal(toss.issued, 3, '방금 받은 토큰이 막히면 또 받지 않는다');
});

test('토스가 거절하면 무엇을 고쳐야 하는지 알려 준다', async (t) => {
  const { connect, plan } = await fakeToss(t);
  await assert.rejects(connect({ ...TOSS, tossSecretKey: 'wrong' }).check(), /Access Key나 Secret Key가 맞지 않아요/);
  plan.push(fail({ errorType: 400, errorCode: 'SHARELINK_OPENAPI_ACCESS_DENIED', reason: '권한이 없어요' }));
  await assert.rejects(connect(TOSS).check(), /출발지 IP에 지금 이 PC의 인터넷 주소\(203\.0\.113\.10\)가 있는지/);
  plan.push(fail({ errorCode: 'SHARELINK_OPENAPI_ACCESS_DENIED' }));
  await assert.rejects(connect(TOSS, { address: async () => { throw new Error('끊김'); } }).link(1), /인터넷 주소가 있는지/);
  plan.push(fail({ reason: '이 상품은 쉐어링크를 만들 수 없어요.' }));
  await assert.rejects(connect(TOSS).link(1), /토스가 거절했어요: 이 상품은 쉐어링크를 만들 수 없어요\./);
  plan.push(fail({ errorCode: '500', reason: 'x' }), { status: 503, body: '<html>' }, { status: 429, body: '' });
  for (let i = 0; i < 3; i += 1) await assert.rejects(connect(TOSS).link(1), /잠시 불안정해요/);
  plan.push({ status: 403, body: '잘못된 요청입니다.' });
  await assert.rejects(connect(TOSS).link(1), /토스가 거절했어요: 403/);
  await connect(TOSS).check();
});

test('이 PC의 인터넷 주소를 알아내고, 엉뚱한 답은 믿지 않는다', async (t) => {
  const answers = ['203.0.113.10\n', '<html>로그인</html>'];
  const api = await fakeApi(t, () => ({ body: answers.shift() }));
  assert.equal(await myAddress(api.base), '203.0.113.10');
  await assert.rejects(myAddress(api.base), /알아내지 못했어요/);
});

test('X와 Threads 토큰은 계정마다 따로 두고, 다른 키를 저장해도 지워지지 않는다', (t) => {
  const dir = tempDir(t);
  saveSecrets({ xClientId: 'client', 엉뚱한이름: '값' }, dir);
  for (const id of [1, 2]) saveXToken(id, { access: `a${id}` }, dir);
  saveThreadsToken(1, { access: 't1' }, dir);
  saveSecrets({ kopisKey: ' k ', xTokens: '덮어쓰기' }, dir);
  saveXToken(1, null, dir);
  assert.deepEqual(loadSecrets(dir), { xClientId: 'client', kopisKey: 'k', xTokens: { 2: { access: 'a2' } }, threadsTokens: { 1: { access: 't1' } } });
  assert.deepEqual(filledGroups(loadSecrets(dir)), { kopis: true, x: true, coupang: false, toss: false, threads: false, storage: false });
});

test('다른 프로그램이 키 파일을 잠깐 잡고 있으면, 놓을 때까지 기다렸다가 저장한다', { skip: process.platform !== 'win32' }, async (t) => {
  const dir = tempDir(t);
  saveXToken(1, { access: 'a1' }, dir);
  const hold = `$file = [IO.File]::Open(${quote(join(dir, 'secrets.json'))}, 'Open', 'Read', 'Read'); 'held'; Start-Sleep -Milliseconds 400; $file.Close()`;
  const holder = spawn('powershell.exe', ['-NoProfile', '-Command', hold]);
  await once(holder.stdout, 'data');
  saveXToken(2, { access: 'a2' }, dir);
  assert.deepEqual(loadSecrets(dir).xTokens, { 1: { access: 'a1' }, 2: { access: 'a2' } });
  await once(holder, 'exit');
});
