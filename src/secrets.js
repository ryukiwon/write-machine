import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { DATA_DIR } from './db.js';

export const KEY_GROUPS = {
  kopis: ['kopisKey'],
  x: ['xClientId'],
  coupang: ['coupangAccessKey', 'coupangSecretKey'],
  toss: ['tossAccessKey', 'tossSecretKey', 'tossPublisherId'],
  threads: ['threadsAppId', 'threadsAppSecret', 'threadsBack'],
  storage: ['supabaseUrl', 'supabaseKey'],
};
// xClientSecret은 앱 종류에 따라 없을 수도 있다. 토스 토큰은 사람이 넣지 않고, 키로 받아서 다음에 또 쓰려고 함께 보관한다.
const NAMES = new Set([...Object.values(KEY_GROUPS).flat(), 'xClientSecret', 'tossToken', 'tossTokenUntil']);

const BUSY = ['EPERM', 'EACCES', 'EBUSY', 'ENOENT'];

/**
 * 백신이나 백업 프로그램이 파일을 잠깐 잡고 있으면 Windows는 읽지도 바꾸지도 못하게 한다.
 * X의 토큰은 한 번 쓰면 새것으로 바뀌어서, 저장하지 못하면 연결이 끊긴다. 그래서 놓을 때까지 3초쯤 다시 해 본다.
 */
function patiently(work) {
  for (let left = 30; ; left -= 1) {
    try {
      return work();
    } catch (error) {
      if (!left || !BUSY.includes(error.code)) throw error;
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 100);
    }
  }
}

export function loadSecrets(dir = DATA_DIR) {
  const file = join(dir, 'secrets.json');
  return existsSync(file) ? JSON.parse(patiently(() => readFileSync(file, 'utf8'))) : {};
}

/** 저장해 둔 것을 읽어 edit로 고쳐서 저장한다. 기다렸다 다시 할 때는 다시 읽어서, 그사이 다른 실행이 저장한 것을 덮지 않는다. */
function change(dir, edit) {
  mkdirSync(dir, { recursive: true });
  const file = join(dir, 'secrets.json');
  return patiently(() => {
    const next = edit(loadSecrets(dir));
    writeFileSync(`${file}.tmp`, JSON.stringify(next, null, 2), { mode: 0o600 });
    renameSync(`${file}.tmp`, file);
    return next;
  });
}

/** 빈 값을 보내면 그 키를 지운다. */
export function saveSecrets(patch, dir = DATA_DIR) {
  return change(dir, (next) => {
    for (const [name, value] of Object.entries(patch)) {
      if (!NAMES.has(name) || typeof value !== 'string') continue;
      const clean = value.trim();
      if (clean) next[name] = clean;
      else delete next[name];
    }
    return next;
  });
}

/** 계정이 앱을 승인하고 받은 토큰을 곳마다 따로 모아 둔다. null이면 지운다. */
const keepToken = (name) => (account, token, dir = DATA_DIR) => change(dir, ({ [name]: tokens, ...rest }) => {
  const { [account]: _, ...others } = tokens ?? {};
  return { ...rest, [name]: token ? { ...others, [account]: token } : others };
});
export const saveXToken = keepToken('xTokens');
export const saveThreadsToken = keepToken('threadsTokens');

/** 화면에는 키 값을 보내지 않고 채워졌는지만 알려 준다. */
export function filledGroups(secrets) {
  return Object.fromEntries(
    Object.entries(KEY_GROUPS).map(([group, names]) => [group, names.every((name) => Boolean(secrets[name]))]),
  );
}
