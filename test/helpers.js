import { mkdtempSync, rmSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { allTimes, loadAccounts } from '../src/accounts.js';
import { getSettings, openDb, saveSettings } from '../src/db.js';
import { runRound } from '../src/round.js';
import { checkTimes } from '../src/schedule.js';
import { addDays, fromKst } from '../src/time.js';

/** 시험이 끝나면 지워지는 폴더. 그 안의 파일을 쓰는 것이 있으면 close로 먼저 닫는다. */
export function tempDir(t, close = () => {}) {
  const dir = mkdtempSync(join(tmpdir(), 'write-machine-'));
  t.after(async () => { await close(); rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }); });
  return dir;
}

/** 그림은 브라우저를 띄워 그리므로, 그림을 보는 시험이 아니면 끈다. */
export function tempDb(t, { pictures = false } = {}) {
  let db;
  db = openDb(tempDir(t, () => db.close()));
  saveSettings(db, { pictures });
  return db;
}

/** 시험에 쓰는 공연 하나. 따로 적지 않으면 서울의 작은 공연장에서 하루만 한다. */
export const showOf = (artist, category, title, { start_date: start = '2027-01-05', ...more } = {}) => ({
  id: `${artist} ${start}`, artist, category, title, field: 'music', rank: null, ranked: 0, area: '서울특별시', venue: '작은 공연장',
  start_date: start, end_date: start, times: '', booking: [], registered: null, sample: 0, ...more,
});

/**
 * Windows가 시각마다 부르는 것처럼 며칠을 돌려 본다. off는 노트북이 꺼져 있던 때, only는 이 계정만 볼 때
 * '29 12:00 정해진 시각 posted'처럼 한 일을 차례로 돌려준다.
 */
export async function liveThrough(db, { from: first, to: last, off = () => false, only, delays = [], deps }) {
  if (only) db.prepare('UPDATE accounts SET resting = 1 WHERE id <> ?').run(only);
  const times = allTimes(loadAccounts(db));
  const done = [];
  for (let day = first; day <= last; day = addDays(day, 1)) {
    for (const time of [...times, ...checkTimes({ ...getSettings(db), times })].sort()) {
      if (off(`${day} ${time}`)) continue;
      const now = fromKst(`${day} ${time}`);
      const from = new Date().toISOString();
      const log = (line) => { const m = /\((.+?)\) (\w+)/.exec(line); if (m) done.push(`${day.slice(8)} ${time} ${m[1]} ${m[2]}`); };
      await runRound({ db, secrets: () => ({}), log, now: () => now, delays, deps: { collect: async () => {}, show: async () => null, ...deps } });
      // 진짜로는 지금 시각이 적히지만, 시험에서는 흉내 낸 시각으로 바꿔 적는다.
      const until = new Date().toISOString();
      for (const column of ['posted_at', 'updated_at']) db.prepare(`UPDATE posts SET ${column} = ? WHERE ${column} BETWEEN ? AND ?`).run(now.toISOString(), from, until);
    }
  }
  return done;
}

/** 이 시험에만 쓰는 서버를 열고 주소를 돌려준다. */
export async function listen(t, handle) {
  const server = createServer(handle);
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => { server.closeAllConnections(); server.close(); });
  return `http://127.0.0.1:${server.address().port}`;
}

/** 바깥 API 대신 쓰는 연습용 서버. answer가 돌려준 { status, body }로 답하고, 받은 요청을 requests에 모은다. */
export async function fakeApi(t, answer) {
  const api = { requests: [] };
  api.base = await listen(t, (req, res) => {
    let text = '';
    req.on('data', (chunk) => { text += chunk; });
    req.on('end', () => {
      const request = { method: req.method, url: req.url, headers: req.headers, text, json: text.startsWith('{') ? JSON.parse(text) : null };
      api.requests.push(request);
      const { status = 200, body } = answer(request);
      res.writeHead(status);
      res.end(typeof body === 'string' ? body : JSON.stringify(body));
    });
  });
  return api;
}

export const ACCOUNT = { id: '77', username: 'concert_test', name: '시험 계정' };

/**
 * 진짜 X API 대신 쓰는 연습용 서버. 받은 글을 posts에 모으고, plan에 적힌 대로 일부러 실패한다.
 * 그림은 pictures에 모으고, uploads에 적은 답이 있으면 그림을 받지 않고 그 답을 준다.
 * token은 지금 통하는 토큰이다. 진짜처럼 새로 받을 때마다 바뀌고, 전 것은 더 쓸 수 없다.
 */
export async function fakeX(t) {
  const x = { posts: [], pictures: [], requests: [], plan: [], uploads: [], grants: 1, token: { access: 'access-1', refresh: 'refresh-1' } };
  const grant = (form) => {
    if (form.grant_type === 'refresh_token' ? form.refresh_token !== x.token.refresh : form.code !== 'good') return null;
    x.grants += 1;
    x.token = { access: `access-${x.grants}`, refresh: `refresh-${x.grants}` };
    return { token_type: 'bearer', expires_in: 7200, access_token: x.token.access, refresh_token: x.token.refresh };
  };
  x.base = await listen(t, (req, res) => {
    let body = '';
    req.on('data', (chunk) => { body += chunk; });
    req.on('end', () => {
      const send = (status, data) => { res.writeHead(status, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(data)); };
      const form = req.url === '/2/oauth2/token' && Object.fromEntries(new URLSearchParams(body));
      x.requests.push({ method: req.method, url: req.url, headers: req.headers, body: form || (body && JSON.parse(body)) });
      if (form) {
        const token = grant(form);
        return token ? send(200, token) : send(400, { error: 'invalid_request', error_description: 'Value passed for the token was invalid.' });
      }
      if (req.headers.authorization !== `Bearer ${x.token.access}`) return send(401, { title: 'Unauthorized', status: 401 });
      if (req.url === '/2/users/me') return send(200, { data: ACCOUNT });
      if (req.method === 'GET') {
        return send(200, {
          data: [...x.posts].reverse().map((p) => ({
            id: p.id,
            text: p.text.replaceAll('&', '&amp;').replace(/https:\/\/\S+/g, 'https://t.co/short1') + (p.media ? ' https://t.co/picture1' : ''),
            ...(p.reply ? { referenced_tweets: [{ type: 'replied_to', id: p.reply.in_reply_to_tweet_id }] } : {}),
          })),
        });
      }
      if (req.url.startsWith('/2/media/')) {
        const refused = req.url.endsWith('/upload') && x.uploads.shift();
        if (refused) return send(refused.status, refused.body);
        const { media, id = String(9001 + x.pictures.length), metadata } = JSON.parse(body);
        if (media) x.pictures.push({ id, bytes: Buffer.from(media, 'base64') });
        else x.pictures.find((p) => p.id === id).alt = metadata.alt_text.text;
        return send(200, { data: { id } });
      }
      const next = x.plan.shift() ?? 'ok';
      const save = () => { const id = String(1000 + x.posts.length); x.posts.push({ id, ...JSON.parse(body) }); return id; };
      if (next === 'ok') return send(201, { data: { id: save(), text: '' } });
      if (next === 'saved-then-drop') { save(); return req.socket.destroy(); }
      if (next === 'drop') return req.socket.destroy();
      return send(next.status, next.body);
    });
  });
  return x;
}

export const THREADS_ACCOUNT = { id: '88', username: 'concert_threads', name: '시험 계정' };

/**
 * 진짜 Threads API 대신 쓰는 연습용 서버. 만들어 둔 글은 made, 올라간 글은 posts에 모은다.
 * plan에 적힌 대로 올리는 요청을 일부러 실패하고, states에 적은 상태를 만드는 중인 글의 상태로 차례로 돌려준다.
 * token은 지금 통하는 토큰이고, 진짜와 달리 새것으로 바꾸면 전 것은 바로 못 쓰게 한다.
 * forgets면 만들어 둔 글의 번호를 잊은 것처럼, denied면 댓글 목록을 볼 권한이 없는 것처럼 답한다.
 */
export async function fakeThreads(t) {
  const api = { made: [], posts: [], requests: [], plan: [], states: [], refusals: [], grants: 1, token: 'token-1', scopes: ['threads_basic', 'threads_content_publish', 'threads_manage_replies'], expires: 0 };
  const oops = (code, message, more) => ({ status: 400, body: { error: { message, type: 'OAuthException', code, fbtrace_id: 'x', ...more } } });
  const grant = () => { api.grants += 1; api.token = `token-${api.grants}`; return { body: { access_token: api.token, token_type: 'bearer', expires_in: 5183944 } }; };
  const publish = (made) => { if (!made.post) { made.post = String(5000 + api.posts.length); api.posts.push({ id: made.post, ...made.form }); } return { body: { id: made.post } }; };
  const answer = (method, path, form) => {
    if (method === 'POST' && path === '/oauth/access_token') return form.code === 'good' ? grant() : oops(100, 'Invalid authorization code');
    if (form.access_token !== api.token) return oops(190, 'Error validating access token', { error_subcode: 463 });
    if (path === '/refresh_access_token' || path === '/access_token') return grant();
    if (path === '/v1.0/me') return { body: THREADS_ACCOUNT };
    if (path === '/v1.0/debug_token') return { body: { data: { is_valid: true, expires_at: api.expires, scopes: api.scopes, user_id: THREADS_ACCOUNT.id } } };
    if (method === 'POST' && path === `/v1.0/${THREADS_ACCOUNT.id}/threads`) {
      const refused = api.refusals.shift();
      if (refused) return refused;
      const id = String(7000 + api.made.length);
      const { access_token: _, ...rest } = form;
      api.made.push({ id, form: rest, post: null });
      return { body: { id } };
    }
    if (method === 'POST' && path === `/v1.0/${THREADS_ACCOUNT.id}/threads_publish`) {
      const made = api.made.find((m) => m.id === form.creation_id);
      const next = api.plan.shift() ?? 'ok';
      if (next === 'ok') return publish(made);
      if (next === 'saved-then-drop') publish(made);
      return typeof next === 'string' ? null : next;
    }
    if (path === `/v1.0/${THREADS_ACCOUNT.id}/threads`) {
      return form.fields === 'id,text' ? { body: { data: api.posts.filter((p) => !p.reply_to_id).map(({ id, text }) => ({ id, text })).reverse() } } : oops(100, '없는 칸');
    }
    if (path === `/v1.0/${THREADS_ACCOUNT.id}/replies`) {
      return api.denied ? oops(10, 'Application does not have permission for this action') : { body: { data: api.posts.filter((p) => p.reply_to_id).map(({ id, text, reply_to_id: parent }) => ({ id, text, replied_to: { id: parent } })).reverse() } };
    }
    const id = path.slice('/v1.0/'.length);
    const made = !api.forgets && api.made.find((m) => m.id === id);
    if (made) return { body: { id, status: made.post ? 'PUBLISHED' : 'FINISHED', ...api.states.shift() } };
    if (api.posts.some((p) => p.id === id)) return { body: { id, permalink: `https://www.threads.com/@${THREADS_ACCOUNT.username}/post/${id}` } };
    return oops(100, '없는 주소');
  };
  api.oops = oops;
  api.base = await listen(t, (req, res) => {
    let text = '';
    req.on('data', (chunk) => { text += chunk; });
    req.on('end', () => {
      const { pathname, searchParams } = new URL(req.url, 'http://127.0.0.1');
      const form = Object.fromEntries(req.method === 'GET' ? searchParams : new URLSearchParams(text));
      api.requests.push({ method: req.method, path: pathname, form });
      const reply = answer(req.method, pathname, form);
      if (!reply) return req.socket.destroy();
      res.writeHead(reply.status ?? 200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(reply.body));
    });
  });
  return api;
}

export const KEYS = { kopisKey: 'kopis-test', xClientId: 'client', xClientSecret: 'secret' };
