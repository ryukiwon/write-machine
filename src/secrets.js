import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { DATA_DIR } from './db.js';

export const KEY_GROUPS = {
  kopis: ['kopisKey'],
  x: ['xClientId'],
  coupang: ['coupangAccessKey', 'coupangSecretKey'],
  toss: ['tossAccessKey', 'tossSecretKey', 'tossPublisherId'],
};
// xClientSecret은 앱 종류에 따라 없을 수도 있다. 토스 토큰은 사람이 넣지 않고, 키로 받아서 다음에 또 쓰려고 함께 보관한다.
const NAMES = new Set([...Object.values(KEY_GROUPS).flat(), 'xClientSecret', 'tossToken', 'tossTokenUntil']);

export function loadSecrets(dir = DATA_DIR) {
  const file = join(dir, 'secrets.json');
  return existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) : {};
}

function write(secrets, dir) {
  mkdirSync(dir, { recursive: true });
  const file = join(dir, 'secrets.json');
  writeFileSync(`${file}.tmp`, JSON.stringify(secrets, null, 2), { mode: 0o600 });
  renameSync(`${file}.tmp`, file);
  return secrets;
}

/** 빈 값을 보내면 그 키를 지운다. */
export function saveSecrets(patch, dir = DATA_DIR) {
  const next = loadSecrets(dir);
  for (const [name, value] of Object.entries(patch)) {
    if (!NAMES.has(name) || typeof value !== 'string') continue;
    const clean = value.trim();
    if (clean) next[name] = clean;
    else delete next[name];
  }
  return write(next, dir);
}

/** 계정이 X에서 앱을 승인하고 받은 토큰. null이면 지운다. */
export function saveXToken(account, token, dir = DATA_DIR) {
  const { xTokens, ...rest } = loadSecrets(dir);
  const { [account]: _, ...others } = xTokens ?? {};
  return write({ ...rest, xTokens: token ? { ...others, [account]: token } : others }, dir);
}

/** 화면에는 키 값을 보내지 않고 채워졌는지만 알려 준다. */
export function filledGroups(secrets) {
  return Object.fromEntries(
    Object.entries(KEY_GROUPS).map(([group, names]) => [group, names.every((name) => Boolean(secrets[name]))]),
  );
}
