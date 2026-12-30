// X 공식 API(v2)로 글을 올린다.
// 로그인은 OAuth 2.0(PKCE)이다. 계정마다 X 화면에서 앱을 승인하면 토큰을 받고, 토큰은 두 시간마다 새것으로 바꾼다.
import { createHash, randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { RemoteError, request, wait } from '../http.js';
import { decodeEntities } from '../text.js';

/** 게시 한 건의 요금(달러). 링크가 들어간 글은 13배 비싸고, 그림은 설명을 다는 데만 요금이 붙는다. */
export const PRICE = { plain: 0.015, withLink: 0.2, picture: 0.005 };

const API = 'https://api.x.com';
const SCOPES = 'tweet.read tweet.write users.read media offline.access';
const RENEW_BEFORE = 60000;
const LET_SAVE = 3000; // 다른 실행이 방금 받은 토큰을 적을 틈

/**
 * 사람이 X에서 앱을 승인하는 화면의 주소. 승인하면 back으로 돌아온다.
 * 그때 state가 같은지 확인하고, code와 verifier로 connectAccount를 부른다.
 */
export function askPermission({ xClientId }, back) {
  const random = (bytes) => randomBytes(bytes).toString('base64url');
  const [state, verifier] = [random(24), random(48)];
  const query = new URLSearchParams({
    response_type: 'code', client_id: xClientId, redirect_uri: back, scope: SCOPES, state,
    code_challenge: createHash('sha256').update(verifier).digest('base64url'), code_challenge_method: 'S256',
  });
  return { state, verifier, url: `https://x.com/i/oauth2/authorize?${String(query).replaceAll('+', '%20')}` };
}

function parse(body) {
  try { return JSON.parse(body); } catch { return {}; } // 오류 화면이 HTML로 올 때도 있다.
}

/** app은 개발자 콘솔에서 만든 앱의 { xClientId, xClientSecret }. 비밀 값이 없는 종류의 앱(Native App)도 있다. */
async function askToken({ xClientId, xClientSecret }, form, { base, now }) {
  const { status, body } = await request(`${base}/2/oauth2/token`, {
    method: 'POST',
    label: 'X',
    headers: {
      'Content-Type': 'application/x-www-form-urlencoded',
      ...(xClientSecret && { Authorization: `Basic ${Buffer.from(`${xClientId}:${xClientSecret}`).toString('base64')}` }),
    },
    body: String(new URLSearchParams({ ...form, ...(!xClientSecret && { client_id: xClientId }) })),
  });
  const info = parse(body);
  if (info.access_token) return { access: info.access_token, refresh: info.refresh_token ?? form.refresh_token, until: now() + info.expires_in * 1000 };
  const fail = (message, more) => new RemoteError(message, { status, detail: info.error_description ?? body.slice(0, 200), ...more });
  if (status === 429 || status >= 500) throw fail('X가 잠시 불안정해요.', { retry: true });
  if (status === 401 || /client/i.test(info.error)) throw fail('X 앱의 Client ID나 Client Secret이 맞지 않아요. 개발자 콘솔에서 다시 복사해 넣어 주세요.', { reconnect: true });
  throw fail(form.refresh_token ? 'X 계정 연결이 풀렸어요. 설정에서 이 계정을 다시 연결해 주세요.' : 'X가 연결을 마치지 못했어요. 다시 연결해 주세요.', { reconnect: true });
}

function explain(status, body) {
  const info = parse(body);
  const detail = info.detail || info.errors?.[0]?.message || info.title || body.slice(0, 200);
  const fail = (message, more = {}) => new RemoteError(message, { status, detail, ...more });
  if (status === 401) return fail('X 계정 연결이 풀렸어요. 설정에서 이 계정을 다시 연결해 주세요.', { reconnect: true });
  if (status === 402 || /credit/i.test(`${info.title} ${detail}`)) return fail('X 크레딧이 떨어졌어요. console.x.com에서 충전해 주세요.');
  if (status === 403 && /duplicate/i.test(detail)) return fail('X가 이미 올라온 글과 똑같다고 막았어요.', { code: 'duplicate' });
  if (status === 403 && /suspend|locked/i.test(detail)) return fail('X가 이 계정을 정지하거나 잠갔어요. X에 직접 들어가서 확인해 주세요.', { reconnect: true });
  if (status === 403 && /permission|scope|write/i.test(detail)) return fail('X 앱에 글을 쓸 권한이 없어요. 설정에서 이 계정을 다시 연결해 주세요.', { reconnect: true });
  if (status === 429) return fail('X 요청 한도에 걸렸어요.', { retry: true });
  if (status >= 500) return fail('X가 잠시 불안정해요.', { retry: true });
  return fail(`X가 거절했어요: ${detail}`);
}

/**
 * token은 이 계정의 { access, refresh, until }. 바꿀 때마다 save를 부른다. 전에 쓰던 refresh는 다시 쓸 수 없어서 바로 저장해야 한다.
 * saved는 지금 저장돼 있는 토큰을 읽는 함수. 자동 실행과 대시보드가 겹치면 그사이 다른 쪽이 토큰을 바꿨을 수 있다.
 */
export function createX(app, token, { save = () => {}, saved = () => null, base = API, now = Date.now, letSave = LET_SAVE } = {}) {
  let current = token;

  /** 다른 실행이 새로 받아 둔 토큰이 있으면 그것을 쓴다. 이미 쓴 refresh로 또 물으면 X가 연결이 풀린 것처럼 거절한다. */
  function takeSaved() {
    const other = saved();
    if (!other?.refresh || other.refresh === current?.refresh) return false;
    current = other;
    return true;
  }

  async function renew() {
    if (takeSaved() && current.until - now() >= RENEW_BEFORE) return;
    if (!current?.refresh) throw new RemoteError('X 계정 연결이 풀렸어요. 설정에서 이 계정을 다시 연결해 주세요.', { unsent: true, reconnect: true });
    try {
      current = await askToken(app, { grant_type: 'refresh_token', refresh_token: current.refresh }, { base, now });
    } catch (error) {
      if (error.reconnect) await wait(letSave);
      if (error.reconnect && takeSaved()) return;
      error.unsent = true; // 글을 보내기 전에 멈췄다.
      throw error;
    }
    save(current);
  }

  async function call(method, path, { params, json, key } = {}) {
    const ask = () => request(`${base}${path}${params ? `?${new URLSearchParams(params)}` : ''}`, {
      method,
      label: 'X',
      headers: { Authorization: `Bearer ${current.access}`, ...(json && { 'Content-Type': 'application/json' }), ...(key && { 'Idempotency-Key': key }) },
      body: json && JSON.stringify(json),
    });
    if (!current || current.until - now() < RENEW_BEFORE) await renew();
    let answer = await ask();
    if (answer.status === 401) {
      await renew();
      answer = await ask();
    }
    if (answer.status < 200 || answer.status >= 300) throw explain(answer.status, answer.body);
    return JSON.parse(answer.body);
  }

  async function upload({ file, alt }) {
    const { data } = await call('POST', '/2/media/upload', { json: { media: readFileSync(file).toString('base64'), media_category: 'tweet_image' } });
    await call('POST', '/2/media/metadata', { json: { id: data.id, metadata: { alt_text: { text: alt } } } });
    return data.id;
  }

  /** 그림을 먼저 올리고 번호를 받는다. 한 번 더 해 봐도 안 되면 picture.skip으로 알리고 글만 올리게 null을 돌려준다. */
  async function attach(picture, again = true) {
    try {
      return await upload(picture);
    } catch (error) {
      error.unsent = true; // 글은 아직 보내지 않았다.
      if (error.reconnect) throw error;
      if (error.retry && again) return attach(picture, false);
      picture.skip(error.message);
      return null;
    }
  }

  return {
    price: PRICE,

    async me() {
      const { data } = await call('GET', '/2/users/me');
      return { id: data.id, username: data.username, name: data.name };
    },

    /** picture는 함께 올릴 그림 { file, alt, skip } */
    async post({ text, replyTo, ad = false, key, picture = null }) {
      const json = { text };
      const media = picture && await attach(picture);
      if (media) json.media = { media_ids: [media] };
      if (replyTo) json.reply = { in_reply_to_tweet_id: replyTo };
      if (ad) json.paid_partnership = true;
      const { data } = await call('POST', '/2/tweets', { json, key });
      return data.id;
    },

    /** 전송 도중 연결이 끊겼을 때, 글이 실제로 올라갔는지 내 최근 글에서 확인한다. */
    async findSent({ account, text, replyTo }) {
      const { data = [] } = await call('GET', `/2/users/${account.id}/tweets`, {
        params: { max_results: 20, 'tweet.fields': 'referenced_tweets' },
      });
      // X는 주소를 짧은 것으로 바꾸고, 그림이 붙은 글에는 그림 주소를 덧붙여 돌려준다. 그래서 주소는 빼고 견준다.
      const plain = (said) => said.replace(/https?:\/\/\S+/g, '').normalize('NFC').replace(/\s+/g, ' ').trim();
      const repliesTo = (t) => t.referenced_tweets?.some((r) => r.type === 'replied_to' && r.id === replyTo);
      return data.find((t) => plain(decodeEntities(t.text)) === plain(text) && (!replyTo || repliesTo(t)))?.id ?? null;
    },
  };
}

/** 승인하고 돌아온 code를 토큰과 X 계정으로 바꾼다. code는 30초 안에 써야 한다. */
export async function connectAccount(app, { code, verifier, back }, { base = API, now = Date.now } = {}) {
  const token = await askToken(app, { grant_type: 'authorization_code', code, redirect_uri: back, code_verifier: verifier }, { base, now });
  return { token, x: await createX(app, token, { base, now }).me() };
}

export const postUrl = (id) => `https://x.com/i/status/${id}`;
