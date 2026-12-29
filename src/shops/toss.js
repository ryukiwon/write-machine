// 토스쇼핑 쉐어링크 API. 상품 번호를 내 링크로 바꾼다. 상품 찾기는 토스가 고른 사람만 쓸 수 있어서 넣지 않았다.
// 문서: https://sharelink-docs.toss.im/developers/open-api
import { isIPv4 } from 'node:net';
import { RemoteError, request, requestText } from '../http.js';

const BASE = 'https://sharelink.toss.im/openapi';
const LOGIN = 'https://oauth2.cert.toss.im/token';
const DAY = 24 * 3600 * 1000;

/** 이 PC가 인터넷에서 쓰는 주소. 토스는 등록해 둔 주소에서 온 요청만 받는다. */
export async function myAddress(url = 'https://checkip.amazonaws.com/') {
  const address = (await requestText(url, { label: '주소 확인 서비스', timeout: 8000 })).trim();
  if (!isIPv4(address)) throw new RemoteError('이 PC의 인터넷 주소를 알아내지 못했어요. 잠시 뒤에 다시 눌러 주세요.');
  return address;
}

/** 토스 앞단에서 거절하면 JSON이 아니라 글자만 온다. */
function parse(body) {
  try { return JSON.parse(body); } catch { return {}; }
}

/**
 * keys에는 사람이 넣은 세 값과, 전에 받아 둔 토큰(tossToken, tossTokenUntil)이 들어 있다.
 * 토큰은 1년쯤 쓸 수 있고 자주 새로 받으면 토스가 막으므로, 받을 때마다 save로 넘겨 보관하게 한다.
 */
export function createToss(keys, { save = () => {}, now = () => new Date(), base = BASE, login = LOGIN, address = myAddress } = {}) {
  let token = Date.parse(keys.tossTokenUntil) - now() > DAY ? keys.tossToken : null;

  async function signIn() {
    const { status, body } = await request(login, {
      method: 'POST',
      label: '토스',
      body: new URLSearchParams({
        grant_type: 'client_credentials', client_id: keys.tossAccessKey, client_secret: keys.tossSecretKey, scope: 'sharelink:read sharelink:write',
      }),
    });
    const { access_token: issued, expires_in: seconds, error } = parse(body);
    if (error === 'invalid_client') throw new RemoteError('토스 Access Key나 Secret Key가 맞지 않아요. 다시 복사해 넣어 주세요.', { status });
    if (!issued) throw new RemoteError(`토스가 키를 받아 주지 않았어요 (${error ?? status}). 잠시 뒤에 다시 해 주세요.`, { status });
    token = issued;
    save({ tossToken: issued, tossTokenUntil: new Date(now().getTime() + seconds * 1000).toISOString() });
  }

  async function explain(status, { errorCode, reason } = {}) {
    if (errorCode === 'SHARELINK_OPENAPI_ACCESS_DENIED') {
      const here = await address().catch(() => null);
      return `토스가 이 PC의 요청을 막았어요. 쉐어링크의 연동 → API 키 발급에서 출발지 IP에 지금 이 PC의 인터넷 주소${here ? `(${here})` : ''}가 있는지 확인해 주세요. 있다면 키와 회원 연동 ID를 다시 복사해 넣어 주세요.`;
    }
    if (status === 401) return '토스 키가 더는 통하지 않아요. 설정에서 토스를 다시 연결해 주세요.';
    if (status === 429 || status >= 500 || errorCode === '500') return '토스가 잠시 불안정해요. 조금 뒤에 다시 해 주세요.';
    return `토스가 거절했어요: ${reason ?? status}`;
  }

  async function call(path, json) {
    const send = () => request(`${base}${path}`, {
      method: json ? 'POST' : 'GET',
      label: '토스 쉐어링크',
      headers: { Authorization: `Bearer ${token}`, ...(json ? { 'Content-Type': 'application/json' } : {}) },
      body: json && JSON.stringify(json),
    });
    const kept = Boolean(token);
    if (!kept) await signIn();
    let answer = await send();
    if (answer.status === 401 && kept) {
      await signIn();
      answer = await send();
    }
    const { resultType, success, error } = parse(answer.body);
    // HTTP 200이어도 실패일 수 있어서 resultType으로 판단한다.
    if (resultType !== 'SUCCESS') throw new RemoteError(await explain(answer.status, error), { status: answer.status });
    return success;
  }

  return {
    check: () => call('/health'),
    /** 상품 번호는 상품 페이지 주소(toss.shopping/t/번호)에 있다. 같은 상품을 다시 물으면 같은 링크가 온다. */
    link: async (tacaId) => (await call('/links', { landingType: 'PRODUCT', tacaId, publisherId: keys.tossPublisherId })).shortUrl,
  };
}
