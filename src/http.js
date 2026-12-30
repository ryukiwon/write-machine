import { squeeze } from './text.js';

/**
 * 바깥 서비스가 돌려준 오류.
 * retry: 잠시 뒤 다시 시도해 볼 만하다. unsent: 글이 올라가지 않은 것이 확실하다. reconnect: 사람이 계정을 다시 연결해야 풀린다.
 */
export class RemoteError extends Error {
  constructor(message, { retry = false, unsent = false, reconnect = false, status = 0, detail = '', code = '', cause } = {}) {
    super(message, { cause });
    this.name = 'RemoteError';
    this.retry = retry;
    this.unsent = unsent;
    this.reconnect = reconnect;
    this.status = status;
    this.detail = detail;
    this.code = code;
  }
}

export const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/** 옛 사이트는 글자를 UTF-8이 아니라 EUC-KR로 보낸다. 응답에 적혀 있지 않으면 화면 앞부분에 적힌 것을 본다. */
async function textOf(response) {
  const bytes = await response.arrayBuffer();
  const type = response.headers.get('content-type') ?? '';
  const said = /charset=/i.test(type) ? type : new TextDecoder('latin1').decode(bytes.slice(0, 2000));
  return new TextDecoder(/charset=["']?(?:euc-kr|ks_c_5601|cp949)/i.test(said) ? 'euc-kr' : 'utf-8').decode(bytes);
}

export async function request(url, { timeout = 20000, label = '사이트', headers, ...init } = {}) {
  try {
    const response = await fetch(url, {
      ...init,
      headers: { 'User-Agent': 'concert-schedule-reader/1.0', ...headers },
      signal: AbortSignal.timeout(timeout),
    });
    return { status: response.status, headers: response.headers, body: await textOf(response) };
  } catch (cause) {
    const slow = cause.name === 'TimeoutError';
    throw new RemoteError(`${label}에 ${slow ? '응답이 없어요' : '연결하지 못했어요'}. 인터넷 연결을 확인해 주세요.`, { retry: true, cause });
  }
}

export async function requestText(url, options = {}) {
  const { status, body } = await request(url, options);
  if (status >= 200 && status < 300) return body;
  throw new RemoteError(`${options.label ?? '사이트'}가 오류를 돌려줬어요 (${status}).`, {
    status,
    retry: status === 429 || status >= 500,
    detail: squeeze(body.replace(/<[^>]*>/g, ' ')).slice(0, 300),
  });
}
