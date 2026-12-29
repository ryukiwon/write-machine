// 계정마다 X에 올리는 길을 연다. 기본은 공식 API다.
import { existsSync } from 'node:fs';
import { saveXToken } from '../secrets.js';
import { createX } from './x.js';

// 이 PC에서만 쓰는 다른 길. local 폴더는 저장소에 올리지 않고, 없으면 공식 API만 쓴다.
const LOCAL = new URL('../../local/connect.js', import.meta.url);
export const local = existsSync(LOCAL) ? await import(LOCAL) : null;

/** secrets는 다시 시도할 때도 쓰므로, 새 토큰을 파일과 함께 여기에도 적는다. */
export function apiFor(id, secrets) {
  const save = (token) => { secrets.xTokens = { ...secrets.xTokens, [id]: token }; saveXToken(id, token); };
  return createX(secrets, secrets.xTokens?.[id], { save });
}

export const connectX = ({ id, via }, secrets) => (local && via === 'local' ? local.open(id) : apiFor(id, secrets));
