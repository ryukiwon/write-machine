// Threads 공식 API로 글을 올린다. 요금은 없다. 글을 먼저 만들어 두고(prepare), 다 만들어지면 그 번호로 올린다(post).
// 토큰은 60일 동안 쓸 수 있고, 프로그램이 그 안에 새것으로 바꾼다.
// Threads는 승인한 뒤 이 PC(localhost)로 돌려보내 주지 않는다. 그래서 사람이 주소창에 나온 주소를 붙여 넣는다.
import { randomBytes } from 'node:crypto';
import { need } from '../errors.js';
import { RemoteError, request, wait } from '../http.js';
import { squeeze } from '../text.js';

const API = 'https://graph.threads.com';
const DAY = 86400000;
const LASTS = 60 * DAY;
const RENEW_AFTER = 7 * DAY; // 받은 지 하루가 지나야 바꿀 수 있다. 넉넉히 일주일마다 바꾼다.
const WAITS = [2, 5, 10, 15, 30, 60, 60]; // 글이 만들어졌는지 보러 가는 사이(초)
/** 승인한 뒤 돌아올 주소. 어디로도 이어지지 않는 주소라서, 주소에 든 코드는 이 PC의 주소창에만 남는다. */
export const BACK = 'https://write-machine.example/threads';
const NEEDS = { threads_basic: '계정 읽기', threads_content_publish: '글 올리기', threads_manage_replies: '댓글 달기' };
const RECONNECT = '설정의 계정에서 다시 연결해 주세요.';
const BUSY = [4, 17, 32, 341, 613]; // 잠시 뒤에 다시 하면 되는 오류 번호

function parse(body) {
  try { return JSON.parse(body); } catch { return {}; }
}

function explain(status, body) {
  const { error = {} } = parse(body);
  const { code, error_subcode: sub } = error;
  const detail = [error.error_user_msg || error.message || body.slice(0, 200), sub && `(${code}/${sub})`].filter(Boolean).join(' ');
  const fail = (message, more = {}) => new RemoteError(message, { status, detail, ...more });
  if (code === 190 || code === 102) return fail(`Threads 연결이 풀렸어요. ${RECONNECT}`, { reconnect: true });
  if (code === 3 || code === 10 || (code >= 200 && code < 300)) return fail(`Threads 앱에 글이나 댓글을 쓸 권한이 없어요. ${RECONNECT}`, { reconnect: true, code: 'denied' });
  if (code === 25 || code === 368) return fail('Threads가 이 계정의 글을 막아 뒀어요. Threads에 직접 들어가서 확인해 주세요.', { reconnect: true });
  if (code === 506) return fail('Threads가 이미 올라온 글과 똑같다고 막았어요.');
  if (code === 9) return fail('Threads에 하루 동안 올릴 수 있는 글을 다 올렸어요.');
  if (code === 1 || code === 2) return fail('Threads가 잠시 불안정해요.', { retry: true, status: 500 }); // 올라갔는지 알 수 없는 오류라서 거절로 치지 않는다.
  if (error.is_transient || status >= 500 || status === 429 || BUSY.includes(code)) return fail('Threads가 잠시 불안정해요.', { retry: true });
  return fail(`Threads가 거절했어요: ${detail}`);
}

/** 잠깐의 문제나 풀린 연결이 아니라, 물어본 것을 Threads가 거절했으면 null */
const orNull = (error) => { if (error.name === 'RemoteError' && !error.retry && (!error.reconnect || error.code === 'denied')) return null; throw error; };

async function call(method, base, path, form) {
  const params = String(new URLSearchParams(Object.entries(form).filter(([, value]) => value)));
  const isGet = method === 'GET';
  const { status, body } = await request(`${base}${path}${isGet ? `?${params}` : ''}`, {
    method, label: 'Threads', ...(!isGet && { headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: params }),
  });
  if (status < 200 || status >= 300) throw explain(status, body);
  return parse(body);
}

/** Threads는 글 하나에 주제를 하나만 단다. 마지막 줄의 해시태그는 빼고, 그 첫 번째를 주제로 단다. */
export function forThreads(text) {
  const lines = text.split('\n');
  const last = lines.at(-1);
  if (lines.length < 2 || !/^#[^\s#]+(?:\s+#[^\s#]+)*$/.test(last)) return { text };
  return { text: lines.slice(0, -1).join('\n').trimEnd(), topic_tag: last.slice(1).split(/\s/)[0].slice(0, 50) };
}

const tokenOf = ({ access_token: access, expires_in: left }, now) => ({ access, at: now, until: now + (left ? left * 1000 : LASTS) });

/**
 * token은 이 계정의 { access, at(받은 때), until }이고, 새것으로 바꿀 때마다 save를 부른다. id는 Threads 계정의 번호
 * host는 그림을 잠깐 올려 두는 곳(host.js). 없으면 글만 올린다.
 */
export function createThreads(token, { id: owner = 'me', save = () => {}, host = null, base = API, now = Date.now, waits = WAITS } = {}) {
  let current = token ?? {};
  const api = (method, path, form = {}) => call(method, base, `/v1.0${path}`, { ...form, access_token: current.access });

  /** 받은 지 일주일이 지난 토큰을 새것으로 바꾼다. 잠깐의 문제로 못 바꾸면 다음에 바꾼다. */
  async function renew() {
    if (!(current.until > now())) throw new RemoteError(`Threads 연결이 끝났어요. ${RECONNECT}`, { unsent: true, reconnect: true });
    if (now() - current.at < RENEW_AFTER) return;
    try {
      current = tokenOf(await call('GET', base, '/refresh_access_token', { grant_type: 'th_refresh_token', access_token: current.access }), now());
    } catch (error) {
      if (error.reconnect) throw Object.assign(error, { unsent: true });
      return;
    }
    save(current);
  }

  /** 다 만들어질 때까지 기다린다. 못 만들었으면 까닭을 담아 던진다. */
  async function finish(id) {
    for (const seconds of waits) {
      await wait(seconds * 1000);
      const { status, error_message: why } = await api('GET', `/${id}`, { fields: 'status,error_message' });
      if (status === 'FINISHED' || status === 'PUBLISHED') return id;
      if (status === 'ERROR' || status === 'EXPIRED') throw new RemoteError(`Threads가 글을 만들지 못했어요${why ? ` (${why})` : ''}.`, { status: 400 });
    }
    throw new RemoteError('Threads가 글을 만드는 데 너무 오래 걸려요.', { retry: true });
  }

  const make = async (form) => finish((await api('POST', `/${owner}/threads`, form)).id);

  /** 그림은 Threads가 주소에서 가져가므로, 다 가져가면 지운다. 그림을 못 쓰면 까닭을 알리고 null */
  async function makeWithPicture(form, { file, alt, skip }) {
    if (!host) { skip('그림을 잠깐 올려 둘 저장소가 연결되지 않았어요'); return null; }
    let put;
    try {
      put = await host.put(file);
      return await make({ ...form, media_type: 'IMAGE', image_url: put.url, alt_text: alt });
    } catch (error) {
      if (error.reconnect || error.name !== 'RemoteError') throw error;
      skip(error.message);
      return null;
    } finally {
      await put?.remove().catch(() => {}); // 못 지운 그림은 저장소에 남을 뿐이다.
    }
  }

  return {
    async me() {
      const { id, username, name } = await api('GET', '/me', { fields: 'id,username,name' });
      return { id, username, name };
    },

    renew,

    /** 글을 만들어 두고 번호를 돌려준다. 아직 올라간 것은 아니다. */
    async prepare({ text, replyTo, picture = null }) {
      await renew();
      const form = { ...forThreads(text), reply_to_id: replyTo };
      try {
        return (picture && await makeWithPicture(form, picture)) ?? await make({ ...form, media_type: 'TEXT' });
      } catch (error) {
        throw Object.assign(error, { unsent: true });
      }
    },

    /** 만들어 둔 글(key)을 올린다. 이미 올라간 번호로 다시 불러도 두 번 올라가지 않고, 올라간 글을 알려 준다. */
    post: async ({ key }) => (await api('POST', `/${owner}/threads_publish`, { creation_id: key })).id,

    /**
     * 올리다가 연결이 끊겼을 때, 만들어 둔 글(key)이 올라갔는지 확인한다.
     * 만든 지 하루가 넘으면 Threads가 그 번호를 잊을 수 있다. 그때는 이 계정에 올라온 글이나 댓글에서 찾는다.
     */
    async findSent({ key, text, replyTo }) {
      const made = await api('GET', `/${key}`, { fields: 'status' }).catch(orNull);
      if (made && made.status !== 'PUBLISHED') return null;
      const id = made && await this.post({ key }).catch(orNull);
      if (id) return id;
      const [list, fields] = replyTo ? ['replies', 'id,text,replied_to'] : ['threads', 'id,text'];
      const own = await api('GET', `/${owner}/${list}`, { fields, limit: 100 }).catch(orNull);
      const wanted = squeeze(forThreads(text).text);
      const same = own?.data?.find((post) => squeeze(post.text) === wanted && (!replyTo || (post.replied_to?.id ?? post.replied_to) === replyTo));
      return same?.id ?? (made ? key : null);
    },

    /** 글을 볼 수 있는 주소 */
    link: async (id) => (await api('GET', `/${id}`, { fields: 'permalink' })).permalink ?? null,
  };
}

/* ---------- 연결하기 ---------- */

/** Threads에서 앱을 승인하는 화면의 주소. state는 돌아온 주소가 이번에 연 것인지 가리는 표시 */
export function askThreads({ threadsAppId, threadsBack }) {
  const state = randomBytes(16).toString('hex');
  const query = new URLSearchParams({ client_id: threadsAppId, redirect_uri: threadsBack, scope: Object.keys(NEEDS).join(','), response_type: 'code', state });
  return { state, url: `https://threads.com/oauth/authorize?${query}` };
}

/** 승인하고 돌아온 주소에 든 코드를 한 시간짜리 토큰으로 바꾼다. */
async function tradeCode({ threadsAppId, threadsAppSecret, threadsBack }, address, { state, base }) {
  const params = URL.canParse(address) ? new URL(address).searchParams : new URLSearchParams();
  need(!params.has('error'), 'Threads에서 앱을 승인하지 않아서 연결하지 않았어요.');
  need(params.get('code'), '승인한 뒤 주소창에 나온 주소를 처음부터 끝까지 붙여 넣어 주세요.');
  need(params.get('state') === state, '이번에 연 승인 화면의 주소가 아니에요. ‘취소’를 누르고 ‘Threads에 연결’부터 다시 해 주세요.');
  const form = { client_id: threadsAppId, client_secret: threadsAppSecret, grant_type: 'authorization_code', redirect_uri: threadsBack, code: params.get('code') };
  return (await call('POST', base, '/oauth/access_token', form)).access_token;
}

/**
 * 붙여 넣은 것(pasted)을 확인하고 { token, threads }로 바꾼다. 승인하고 돌아온 주소여도 되고, 개발자 화면에서 받은 토큰이어도 된다.
 * 한 시간짜리 토큰은 앱 시크릿으로 60일짜리와 바꾼다.
 */
export async function finishThreads(app, pasted, { state = null, base = API, now = Date.now } = {}) {
  const access = /^https?:/i.test(pasted) ? await tradeCode(app, pasted, { state, base }) : pasted;
  const threads = await createThreads({ access }, { base, now }).me();
  // 권한과 끝나는 때를 못 읽어도 연결은 한다. 권한이 모자라면 글을 올릴 때 드러난다.
  const { data = {} } = await call('GET', base, '/v1.0/debug_token', { input_token: access, access_token: access }).catch(() => ({}));
  const missing = Object.keys(NEEDS).filter((scope) => data.scopes && !data.scopes.includes(scope));
  need(!missing.length, `이 토큰에는 권한이 모자라요. ${missing.map((scope) => `${NEEDS[scope]}(${scope})`).join(', ')} 권한을 켜고 토큰을 다시 받아 주세요.`);
  const until = (data.expires_at ?? 0) * 1000;
  if (until - now() > DAY) return { threads, token: { access, at: now(), until } };
  return { threads, token: tokenOf(await call('GET', base, '/access_token', { grant_type: 'th_exchange_token', client_secret: app.threadsAppSecret, access_token: access }), now()) };
}
