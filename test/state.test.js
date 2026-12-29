// 대시보드가 읽어 가는 상태 가운데 '확인 필요' 화면, 공연 목록, 다시 시도 버튼이 쓰는 부분
import assert from 'node:assert/strict';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

process.env.WRITE_MACHINE_DATA = join(tmpdir(), 'write-machine-no-keys'); // 이 PC에 저장해 둔 진짜 키를 읽지 않게 한다.
const { answerTo } = await import('../src/checks.js');
const { readState, retryPlan } = await import('../src/state.js');
const { addDays, kst, shortDay } = await import('../src/time.js');
const { tempDb } = await import('./helpers.js');

test('확인 필요 화면에 물을 것과 근거, 바뀐 일정, 대답한 것을 보낸다', (t) => {
  const db = tempDb(t);
  const now = new Date();
  const day = (n) => addDays(kst(now).date, n);
  const at = now.toISOString();
  const add = db.prepare(`INSERT INTO shows (id, title, start_date, end_date, venue, area, times, players, organizer, artist, category, field, listed_at, checked_at)
    VALUES (?, ?, ?, ?, '벡스코 오디토리움', '부산광역시', '', '', '공연기획사', ?, 'idol', 'music', ?, ?)`);
  for (const [id, title, artist, start] of [['ask', '유리 로즈 콘서트', '유리', day(10)], ['said', '유리 킴 콘서트', '유리', day(12)], ['fine', '아이브 콘서트', '아이브', day(14)]]) add.run(id, title, start, start, artist, at, at);
  const told = { kind: 'show', id: 'gone', name: '아이브', title: '아이브 콘서트 [부산]', until: `${day(20)} 23:59`, facts: { 날짜: shortDay(day(20)), 장소: '벡스코' } };
  db.prepare("INSERT INTO posts (account, slot, mode, status, main_id, facts, created_at, updated_at) VALUES (1, ?, 'test', 'posted', 'm', ?, ?, ?)").run(`${day(-1)} 12:00`, JSON.stringify([told]), at, at);
  const change = db.prepare("INSERT INTO changes (show, title, artist, category, fact, old_value, new_value, at) VALUES ('fine', '아이브 콘서트', '아이브', 'idol', ?, ?, ?, ?)");
  change.run('날짜', '1.1(금)', '1.2(토)', at);
  change.run('장소', '벡스코', '킨텍스', at);
  answerTo(db, { key: 'name:said:유리', answer: 'no' }, now);

  const { checks, shows } = readState(db, { automation: { on: false }, clock: null, collecting: false, signIn: null, callback: '' });
  const [gone, name, ...more] = checks.questions;
  assert.deepEqual(more, []);
  assert.deepEqual([gone.told.when, gone.posts, gone.others.map((s) => s.title)], [told.facts.날짜, [{ account: '아이돌', slot: `${day(-1)} 12:00` }], ['아이브 콘서트']]);
  assert.deepEqual([name.kind, name.key, name.why, name.show.when, name.show.venue], ['name', 'name:ask:유리', '제목에 적힌 이름이 ‘유리 로즈’일 수 있어요.', shortDay(day(10)), '벡스코 오디토리움']);
  assert.match(name.show.url, /^https:\/\/kopis\.or\.kr\/.+mt20Id=ask$/);
  assert.deepEqual(checks.changes.map((c) => [c.title, c.facts]), [['아이브 콘서트', [{ fact: '날짜', from: '1.1(금)', to: '1.2(토)' }, { fact: '장소', from: '벡스코', to: '킨텍스' }]]], '한 번에 바뀐 것은 한 줄로 묶는다');
  assert.deepEqual(checks.answered.map((a) => [a.key, a.answer, a.title]), [['name:said:유리', 'no', '유리 킴 콘서트']]);
  assert.deepEqual(Object.fromEntries(shows.map((s) => [s.id, s.doubt])), { ask: 'waiting', said: 'answered', fine: null });
});

test('다시 시도하면 X에 실제로 나가는지 맞게 알린다', () => {
  const plan = (post, mode) => { const { resume, unsure, goesLive } = retryPlan({ mode: 'live', main_id: null, send_key: null, ...post }, { mode }); return [resume, unsure, goesLive]; };
  assert.deepEqual(plan({}, 'test'), [false, false, false], '보낸 적이 없으면 계정의 지금 방식으로 새로 올린다');
  assert.deepEqual(plan({ mode: 'test' }, 'live'), [false, false, true]);
  assert.deepEqual(plan({ send_key: 'main-1-1' }, 'test'), [false, true, true], '올라갔는지 모르는 글은 확인부터 한다');
  assert.deepEqual(plan({ main_id: '1', send_key: 'reply-1-1' }, 'test'), [true, false, true], '이미 올라간 글에는 댓글만 이어서 단다');
});
