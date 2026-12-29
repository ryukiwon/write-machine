// 쿠팡 파트너스 API. 상품 찾기와, 상품 주소를 내 링크로 바꾸기. 최종 승인을 받은 계정에만 키가 나온다.
// 문서: https://partners.coupang.com/#help/open-api
import { createHmac } from 'node:crypto';
import { getSettings, saveSettings } from '../db.js';
import { RemoteError, requestText } from '../http.js';
import { hoursSince } from '../time.js';

const BASE = 'https://api-gateway.coupang.com';
const API = '/v2/providers/affiliate_open_api/apis/openapi';
// 한도에 닿으면 하루 동안 막히고, 세 번 어기면 파트너스 기능이 모두 막힌다.
// 예전 안내서의 한도(한 시간에 검색 10번, 나머지 100번)보다 적게 부른다.
const SEARCH = { meter: 'coupangCalls', perHour: 8 };
const LINK = { meter: 'coupangLinkCalls', perHour: 40 };

export function coupangAuth({ method, path, query, keys, now }) {
  const signedDate = now.toISOString().replace(/\.\d+/, '').replace(/[-:]/g, '').slice(2);
  const signature = createHmac('sha256', keys.coupangSecretKey).update(signedDate + method + path + query).digest('hex');
  return `CEA algorithm=HmacSHA256, access-key=${keys.coupangAccessKey}, signed-date=${signedDate}, signature=${signature}`;
}

function takeTurn(db, { meter, perHour }, now) {
  const recent = getSettings(db)[meter].filter((at) => hoursSince(at, now) < 1);
  if (recent.length >= perHour) throw new RemoteError(`쿠팡에는 한 시간에 ${perHour}번까지만 물어봐요. 한 시간 뒤에 다시 해 주세요.`);
  saveSettings(db, { [meter]: [...recent, now.toISOString()] });
}

async function call({ method = 'GET', path, query = '', json, refused = (reason) => `쿠팡 파트너스 오류: ${reason}`, keys, now, base }) {
  const body = await requestText(`${base}${path}${query && `?${query}`}`, {
    method,
    label: '쿠팡 파트너스',
    headers: {
      Authorization: coupangAuth({ method, path, query, keys, now }),
      ...(json ? { 'Content-Type': 'application/json' } : {}),
    },
    body: json && JSON.stringify(json),
  }).catch((error) => {
    if (error.status !== 401 && error.status !== 403) throw error;
    throw new RemoteError('쿠팡 파트너스 키가 맞지 않아요. 두 값을 다시 복사해 넣어 주세요.', { status: error.status, cause: error });
  });
  const result = JSON.parse(body);
  if (result.rCode !== '0') throw new RemoteError(refused(result.rMessage || result.message || result.rCode));
  return result.data;
}

export async function searchCoupang(db, keyword, { keys, now = new Date(), base = BASE }) {
  takeTurn(db, SEARCH, now);
  const query = new URLSearchParams({ keyword, limit: 10 }).toString();
  return (await call({ path: `${API}/products/search`, query, keys, now, base }))?.productData ?? [];
}

/** 쿠팡 상품 주소를 내 제휴 링크로 바꾼다. */
export async function coupangLink(db, url, { keys, now = new Date(), base = BASE }) {
  takeTurn(db, LINK, now);
  const refused = (reason) => `쿠팡이 이 상품은 내 링크로 바꿔 주지 않아요 (${reason}). 판매자가 막아 둔 상품일 수 있으니 다른 상품을 골라 주세요.`;
  const [made] = await call({ method: 'POST', path: `${API}/v1/deeplink`, json: { coupangUrls: [url] }, refused, keys, now, base }) ?? [];
  if (!made?.shortenUrl) throw new RemoteError(refused('링크 없음'));
  return made.shortenUrl;
}
