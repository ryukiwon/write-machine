// Threads는 그림을 파일로 받지 않고 인터넷 주소에서 가져간다. 그래서 Supabase 저장소에 잠깐 올려 두고, Threads가 가져가면 지운다.
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { RemoteError, request } from '../http.js';

const BUCKET = 'cards';

/** 저장소 주소(supabaseUrl)와 비밀 키(supabaseKey)가 없으면 null */
export function pictureHost({ supabaseUrl, supabaseKey }) {
  if (!supabaseUrl || !supabaseKey) return null;
  const base = `${supabaseUrl.replace(/\/+$/, '')}/storage/v1`;
  // 예전 키(eyJ…)는 로그인 토큰이기도 해서 두 곳에 다 넣어야 하고, 새 키(sb_secret_…)는 apikey에만 넣는다.
  const auth = { apikey: supabaseKey, ...(supabaseKey.startsWith('eyJ') && { Authorization: `Bearer ${supabaseKey}` }) };

  async function call(method, path, { body, type } = {}) {
    const answer = await request(`${base}${path}`, { method, label: '그림 저장소', headers: { ...auth, ...(type && { 'Content-Type': type }) }, body });
    if (answer.status >= 200 && answer.status < 300) return true;
    if (/already exists|duplicate/i.test(answer.body)) return false;
    const refused = answer.status === 401 || answer.status === 403;
    throw new RemoteError(refused ? '그림 저장소의 키가 맞지 않아요.' : `그림 저장소가 오류를 돌려줬어요 (${answer.status}).`, {
      status: answer.status, retry: answer.status >= 500, detail: answer.body.slice(0, 200),
    });
  }

  return {
    /** 누구나 볼 수 있는 폴더를 만들어 둔다. 이미 있으면 그대로 쓴다. 키가 맞는지도 여기서 드러난다. */
    ready: () => call('POST', '/bucket', { type: 'application/json', body: JSON.stringify({ id: BUCKET, name: BUCKET, public: true }) }),

    /** 그림을 올리고 { url, remove }를 돌려준다. */
    async put(file) {
      const name = `${randomUUID()}.png`;
      await call('POST', `/object/${BUCKET}/${name}`, { type: 'image/png', body: readFileSync(file) });
      return { url: `${base}/object/public/${BUCKET}/${name}`, remove: () => call('DELETE', `/object/${BUCKET}/${name}`) };
    },
  };
}
