// Threads 공식 API로 연결하고 올리는 길과, 그림을 잠깐 올려 두는 저장소. 진짜 Threads와 Supabase에는 접속하지 않는다.
import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import test from 'node:test';
import { pictureHost } from '../src/platforms/host.js';
import { askThreads, createThreads, finishThreads, forThreads } from '../src/platforms/threads.js';
import { THREADS_ACCOUNT, fakeApi, fakeThreads, tempDir } from './helpers.js';

const DAY = 86400000;
const NOW = Date.parse('2026-12-30T03:00:00Z');
const fresh = (api, more) => ({ access: api.token, at: NOW - DAY, until: NOW + 59 * DAY, ...more });
const open = (api, more) => createThreads(fresh(api), { id: THREADS_ACCOUNT.id, base: api.base, now: () => NOW, waits: [0, 0, 0], ...more });
/** 만들고 바로 올린다. */
const post = async (threads, message) => threads.post({ key: await threads.prepare(message) });

test('해시태그 줄은 빼고 첫 번째 것만 주제로 단다', () => {
  assert.deepEqual(forThreads('🎫 내일 티켓 오픈\n\n별바다 콘서트\n\n#별바다 #콘서트'), { text: '🎫 내일 티켓 오픈\n\n별바다 콘서트', topic_tag: '별바다' });
  assert.deepEqual(forThreads('별바다 #1 앨범\n콘서트'), { text: '별바다 #1 앨범\n콘서트' });
  assert.deepEqual(forThreads('#별바다'), { text: '#별바다' }, '해시태그뿐인 글은 그대로 둔다');
});

test('글을 만들고, 다 만들어지면 올리고, 그 글에 댓글을 단다', async (t) => {
  const api = await fakeThreads(t);
  api.states = [{ status: 'IN_PROGRESS' }];
  const threads = open(api);
  const main = await post(threads, { text: '본문\n\n#별바다' });
  const reply = await post(threads, { text: '댓글', replyTo: main });
  assert.deepEqual(api.posts, [{ id: main, text: '본문', topic_tag: '별바다', media_type: 'TEXT' }, { id: reply, text: '댓글', reply_to_id: main, media_type: 'TEXT' }]);
  assert.equal(await threads.link(main), `https://www.threads.com/@concert_threads/post/${main}`);
  assert.deepEqual(await threads.me(), THREADS_ACCOUNT);
  assert.ok(api.requests.filter((r) => r.method === 'GET').length >= 3, '만드는 중이면 기다렸다가 다시 본다');
});

test('만들지 못하면 올리지 않은 것이 확실하고, 올리다 끊기면 올라갔는지 확인한다', async (t) => {
  const api = await fakeThreads(t);
  const threads = open(api);
  api.states = [{ status: 'ERROR', error_message: 'UNKNOWN' }];
  await assert.rejects(threads.prepare({ text: '하나' }), { unsent: true, message: /글을 만들지 못했어요 \(UNKNOWN\)/ });
  api.states = Array(3).fill({ status: 'IN_PROGRESS' });
  await assert.rejects(threads.prepare({ text: '하나' }), { unsent: true, retry: true, message: /너무 오래 걸려요/ });

  const key = await threads.prepare({ text: '둘' });
  const sent = () => threads.findSent({ key, text: '둘' });
  assert.equal(await sent(), null);
  api.plan = ['drop'];
  await assert.rejects(threads.post({ key }), { retry: true, unsent: false });
  assert.equal(await sent(), null, '올라가지 않았다');
  api.plan = ['saved-then-drop'];
  await assert.rejects(threads.post({ key }), { retry: true, unsent: false });
  assert.equal(await sent(), api.posts[0].id, '올라가 있었다');
  assert.equal(api.posts.length, 1);
});

test('시간이 지나 Threads가 만들어 둔 번호를 잊었으면, 올라온 글과 댓글에서 찾는다', async (t) => {
  const api = await fakeThreads(t);
  const threads = open(api);
  /** 올라갔는데 답을 못 받은 것 */
  const cut = async (message) => {
    const key = await threads.prepare(message);
    api.plan = ['saved-then-drop'];
    await assert.rejects(threads.post({ key }), { retry: true });
    return { ...message, key };
  };
  const main = await cut({ text: '본문\n\n#별바다' });
  const [{ id }] = api.posts;
  const before = await post(threads, { text: '같은 댓글', replyTo: '전에 올린 글' });
  const never = { text: '같은 댓글', replyTo: id, key: await threads.prepare({ text: '같은 댓글', replyTo: id }) };
  api.forgets = true;
  assert.equal(await threads.findSent(main), id);
  assert.equal(await threads.findSent(never), null, '다른 글에 단 같은 댓글로 헷갈리지 않는다');
  const reply = await cut({ text: '같은 댓글', replyTo: id }).catch(() => null);
  assert.equal(reply, null, '번호를 잊으면 만드는 중인지도 볼 수 없다');
  api.forgets = false;
  const sent = await cut({ text: '같은 댓글', replyTo: id });
  api.forgets = true;
  assert.deepEqual([await threads.findSent(sent), before], [api.posts.at(-1).id, api.posts[1].id]);
  api.denied = true;
  assert.equal(await threads.findSent(sent), null, '댓글 목록을 볼 권한이 없어도 연결을 끊지 않는다');
});

test('오류마다 다시 할지, 다시 연결할지, 그만둘지 가린다', async (t) => {
  const api = await fakeThreads(t);
  const threads = open(api);
  const refuse = (...error) => { api.refusals = [api.oops(...error)]; return threads.prepare({ text: '글' }).catch(({ message, retry, reconnect, unsent }) => ({ message, retry, reconnect, unsent })); };
  const cases = [
    [[190, '만료'], /연결이 풀렸어요/, false, true], [[10, '권한 없음'], /권한이 없어요/, false, true], [[200, '권한 없음'], /권한이 없어요/, false, true], [[368, '막힘'], /막아 뒀어요/, false, true],
    [[4, '너무 많음'], /잠시 불안정해요/, true, false], [[2, '점검'], /잠시 불안정해요/, true, false], [[100, '이상함', { is_transient: true }], /잠시 불안정해요/, true, false],
    [[100, '글이 너무 길어요', { error_user_msg: '500자까지예요' }], /거절했어요: 500자까지예요/, false, false], [[506, '같은 글'], /똑같다고/, false, false],
  ];
  for (const [error, message, retry, reconnect] of cases) {
    const got = await refuse(...error);
    assert.match(got.message, message);
    assert.deepEqual([got.retry, got.reconnect, got.unsent], [retry, reconnect, true], error[1]);
  }
  assert.equal(api.posts.length, 0);
});

test('받은 지 일주일이 지난 토큰은 새것으로 바꿔 저장하고, 못 바꾸면 쓰던 것으로 올린다', async (t) => {
  const api = await fakeThreads(t);
  const saved = [];
  const threads = open(api, { save: (token) => saved.push(token) });
  await threads.prepare({ text: '하나' });
  assert.deepEqual(saved, [], '받은 지 얼마 안 된 토큰은 그대로 쓴다');

  const old = createThreads(fresh(api, { at: NOW - 8 * DAY }), { id: THREADS_ACCOUNT.id, base: api.base, now: () => NOW, waits: [0], save: (token) => saved.push(token) });
  await old.prepare({ text: '둘' });
  await old.prepare({ text: '셋' });
  assert.deepEqual(saved, [{ access: 'token-2', at: NOW, until: NOW + 5183944000 }], '한 번만 바꾼다');

  const ended = createThreads(fresh(api, { until: NOW - 1 }), { base: api.base, now: () => NOW });
  await assert.rejects(ended.prepare({ text: '넷' }), { reconnect: true, unsent: true, message: /연결이 끝났어요/ });
  const away = createThreads(fresh(api, { at: NOW - 8 * DAY }), { id: THREADS_ACCOUNT.id, base: api.base, now: () => NOW, waits: [0] });
  api.token = '다른 토큰';
  await assert.rejects(away.prepare({ text: '다섯' }), { reconnect: true, unsent: true });
});

test('승인하고 돌아온 주소를 붙여 넣으면 60일짜리 토큰으로 바꾼다', async (t) => {
  const api = await fakeThreads(t);
  const app = { threadsAppId: '123', threadsAppSecret: 'shh', threadsBack: 'https://write-machine.example/threads' };
  const asked = new URL(askThreads(app).url);
  assert.equal(asked.origin + asked.pathname, 'https://threads.com/oauth/authorize');
  const { state, ...query } = Object.fromEntries(asked.searchParams);
  assert.deepEqual(query, { client_id: '123', redirect_uri: app.threadsBack, scope: 'threads_basic,threads_content_publish,threads_manage_replies', response_type: 'code' });
  assert.match(state, /^[0-9a-f]{32}$/);

  const connect = (pasted) => finishThreads(app, pasted, { state, base: api.base, now: () => NOW });
  const back = (more) => `${app.threadsBack}?${new URLSearchParams(more)}#_`;
  assert.deepEqual(await connect(back({ code: 'good', state })), { threads: THREADS_ACCOUNT, token: { access: 'token-3', at: NOW, until: NOW + 5183944000 } });
  assert.deepEqual(api.requests[0].form, { client_id: '123', client_secret: 'shh', grant_type: 'authorization_code', redirect_uri: app.threadsBack, code: 'good' });
  await assert.rejects(connect(back({ code: 'good', state: '다른 때 연 화면' })), { name: 'Error', message: /‘Threads에 연결’부터 다시/ });
  await assert.rejects(connect(app.threadsBack), { name: 'Error', message: /처음부터 끝까지/ });
  await assert.rejects(connect(back({ error: 'access_denied', state })), { name: 'Error', message: /승인하지 않아서/ });

  // 개발자 화면에서 받은 토큰을 그대로 넣어도 된다.
  api.expires = (NOW + 60 * DAY) / 1000;
  assert.deepEqual(await connect(api.token), { threads: THREADS_ACCOUNT, token: { access: 'token-3', at: NOW, until: NOW + 60 * DAY } });
  api.expires = (NOW + 3600000) / 1000;
  assert.deepEqual((await connect(api.token)).token, { access: 'token-4', at: NOW, until: NOW + 5183944000 });
  api.scopes = ['threads_basic', 'threads_content_publish'];
  await assert.rejects(connect(api.token), { message: /댓글 달기\(threads_manage_replies\) 권한을 켜고/ });
  await assert.rejects(connect('틀린 토큰'), { reconnect: true });
});

test('그림은 저장소에 잠깐 올려 두고, Threads가 가져가면 지운다', async (t) => {
  const file = join(tempDir(t), 'card.png');
  writeFileSync(file, 'PNG 그림');
  const files = new Map();
  const store = await fakeApi(t, ({ method, url, headers, text }) => {
    if (headers.apikey !== 'sb_secret_1') return { status: 401, body: { message: 'Invalid API key' } };
    if (url.endsWith('/bucket')) return files.has('bucket') ? { status: 400, body: { statusCode: '409', error: 'Duplicate', message: 'The resource already exists' } } : (files.set('bucket', true), { body: { name: 'cards' } });
    if (method === 'DELETE') files.delete(url); else files.set(url, text);
    return { body: {} };
  });
  const host = pictureHost({ supabaseUrl: `${store.base}/`, supabaseKey: 'sb_secret_1' });
  assert.equal(await host.ready(), true);
  assert.equal(await host.ready(), false, '이미 있는 폴더는 그대로 쓴다');
  assert.equal(store.requests[0].headers.authorization, undefined, '새 키는 apikey에만 넣는다');
  await assert.rejects(pictureHost({ supabaseUrl: store.base, supabaseKey: '틀린키'.replace(/./g, 'x') }).ready(), { message: /키가 맞지 않아요/ });
  assert.equal(pictureHost({}), null);

  const api = await fakeThreads(t);
  const notes = [];
  const picture = { file, alt: '일정 그림', skip: (why) => notes.push(why) };
  await post(open(api, { host }), { text: '본문', picture });
  const [{ image_url: url, ...made }] = api.posts;
  assert.deepEqual(made, { id: '5000', text: '본문', media_type: 'IMAGE', alt_text: '일정 그림' });
  assert.match(url, new RegExp(`^${store.base}/storage/v1/object/public/cards/[0-9a-f-]{36}\\.png$`));
  assert.deepEqual([[...files.keys()], store.requests.at(-1).method, notes], [['bucket'], 'DELETE', []]);

  // 그림에 문제가 있으면 글만 올린다.
  api.states = [{ status: 'ERROR', error_message: 'FAILED_DOWNLOADING_IMAGE' }];
  await post(open(api, { host }), { text: '둘', picture });
  await post(open(api), { text: '셋', picture });
  assert.deepEqual(api.posts.slice(1).map((p) => [p.text, p.media_type]), [['둘', 'TEXT'], ['셋', 'TEXT']]);
  assert.match(notes[0], /FAILED_DOWNLOADING_IMAGE/);
  assert.match(notes[1], /저장소가 연결되지 않았어요/);
  assert.equal(files.size, 1);
});
