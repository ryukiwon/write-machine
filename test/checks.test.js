// 바뀐 정보와 틀린 정보를 가려내는 일. 의심스러운 공연은 글에 쓰지 않고, 이미 올린 글은 댓글로 바로잡는다.
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import { loadAccounts, putAccount, saveAccount } from '../src/accounts.js';
import { classify, loadArtists } from '../src/artists.js';
import { answerTo, findDoubts, readDoubts, takeBack } from '../src/checks.js';
import { collect } from '../src/collect.js';
import { composeFix } from '../src/compose.js';
import { openDb } from '../src/db.js';
import { GENRES } from '../src/genres.js';
import { sendFixes, writeFixes } from '../src/fixes.js';
import { RemoteError } from '../src/http.js';
import { runSlot } from '../src/pipeline.js';
import { createX } from '../src/platforms/x.js';
import { runRound } from '../src/round.js';
import { parseDetailRow } from '../src/sources/kopis.js';
import { X_LIMIT, looksLikeUrl, weight } from '../src/text.js';
import { fromKst } from '../src/time.js';
import { ACCOUNT, KEYS, fakeX, tempDb, tempDir } from './helpers.js';

const at = (text) => fromKst(text);
const NOW = at('2026-12-29 12:00');
const SLOT = '2026-12-29 12:00';

/** KOPIS에서 자세히 본 공연을 넣는다. */
function addShow(db, id, title, { start = '2027-01-10', end = start, venue = '벡스코 오디토리움', times = '', visit = false, players = '', organizer = '공연기획사', checked = NOW } = {}) {
  const found = classify({ title, visit }, loadArtists(db));
  db.prepare(`INSERT INTO shows (id, title, start_date, end_date, venue, area, times, visit, players, organizer, artist, category, listed_at, checked_at)
    VALUES (?, ?, ?, ?, ?, '부산광역시', ?, ?, ?, ?, ?, ?, ?, ?)`)
    .run(id, title, start, end, venue, times, Number(visit), players, organizer, found?.name ?? null, found?.category ?? null, NOW.toISOString(), checked?.toISOString() ?? null);
}

function addOpening(db, id, title, { site = 'YES24', openAt = '2026-12-30 20:00', when = null, venue = null, listed = NOW } = {}) {
  const found = classify({ title }, loadArtists(db));
  db.prepare('INSERT INTO openings (id, site, title, open_at, show_when, venue, artist, category, listed_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)')
    .run(id, site, title, openAt, when, venue, found.name, found.category, listed.toISOString());
}

/** 저장해 둔 공연을 KOPIS의 답 모양으로. 다시 물어보면 patch대로 바뀌어 있다. */
const kopisOf = (db, id, patch = {}) => {
  const s = db.prepare('SELECT * FROM shows WHERE id = ?').get(id);
  return s && { id, title: s.title, start: s.start_date, end: s.end_date, venue: s.venue, area: s.area, times: s.times, booking: [], visit: Boolean(s.visit), cast: s.players, organizer: s.organizer, ...patch };
};

/** 모든 장르를 맡은 계정 하나. X에 실제로 올리는 것처럼 연습용 서버에 이어 둔다. */
async function setup(t, { live = true } = {}) {
  const db = tempDb(t);
  const x = await fakeX(t);
  const account = putAccount(db, { name: '시험 계정', categories: Object.keys(GENRES), times: ['12:00', '18:00'] }, at('2026-12-01 00:00'));
  for (const { id } of loadAccounts(db)) if (id !== account) saveAccount(db, id, { resting: true });
  if (live) {
    saveAccount(db, account, { mode: 'live', via: 'api', x: ACCOUNT, startedAt: '2026-12-29 11:00' });
    db.prepare("INSERT INTO settings (key, value) VALUES ('collect', ?)").run(JSON.stringify({ kopis: { ok: true, at: NOW.toISOString(), count: 1 } }));
  }
  const deps = { publisher: () => createX(KEYS, { ...x.token, until: Date.now() + 3600000 }, { base: x.base }), show: async (key, id) => kopisOf(db, id), collect: async () => {} };
  const log = [];
  return {
    db, x, account, log,
    run: (more, now = NOW) => runSlot({ db, secrets: KEYS, account, slot: SLOT, now: () => now, delays: [1], deps: { ...deps, ...more } }),
    round: (time, more) => runRound({ db, secrets: () => KEYS, log: (line) => log.push(line), now: () => at(time), delays: [1], deps: { ...deps, ...more } }),
  };
}
const lastPost = (db) => db.prepare('SELECT * FROM posts ORDER BY id DESC').get();
const facts = (db) => JSON.parse(lastPost(db).facts);
const names = (questions) => questions.map((q) => [q.kind, (q.show ?? q.opening).id]);
const questionsOf = (db) => readDoubts(db).questions;

test('전에 만든 데이터에는 없는 칸을 더하고, 있던 내용은 그대로 둔다', (t) => {
  let db;
  const dir = tempDir(t, () => db.close());
  db = openDb(dir);
  addShow(db, 'A', '아이브 콘서트', { players: '안유진' });
  db.close();
  const old = new DatabaseSync(join(dir, 'data.db'));
  old.exec(`ALTER TABLE shows DROP COLUMN players; ALTER TABLE shows DROP COLUMN organizer; ALTER TABLE posts DROP COLUMN facts; ALTER TABLE posts DROP COLUMN fixes;
    DROP TABLE changes; DROP TABLE answers;`);
  old.close();
  for (const _ of [1, 2]) { // 다시 열어도 된다.
    db = openDb(dir);
    const { title, artist, players, organizer } = db.prepare('SELECT * FROM shows').get();
    assert.deepEqual([title, artist, players, organizer], ['아이브 콘서트', 'IVE', '', null]);
    assert.deepEqual([db.prepare('SELECT facts, fixes FROM posts').all(), db.prepare('SELECT * FROM changes').all(), db.prepare('SELECT * FROM answers').all()], [[], [], []]);
    db.close();
  }
  db = openDb(dir);
});

test('KOPIS의 주최, 주관, 기획사는 한 번씩만 적는다', () => {
  const xml = '<entrpsnmH>(주)루트59, 라이브아트(유)</entrpsnmH><entrpsnmA>라이브아트(유)</entrpsnmA><entrpsnmP>(주)디컴퍼니</entrpsnmP><entrpsnm> </entrpsnm>';
  assert.equal(parseDetailRow(xml).organizer, '(주)루트59, 라이브아트(유), (주)디컴퍼니');
  assert.equal(parseDetailRow('').organizer, '');
});

test('함께 나오는 손님보다 주인공의 이름을, 이름이 겹치는 다른 가수보다 제 이름을 쓴다', (t) => {
  const artists = loadArtists(tempDb(t));
  const name = (title) => classify({ title }, artists)?.name ?? null;
  // KOPIS에 실제로 올라온 제목들
  assert.equal(name('너트30 페스티벌, 크라잉넛 with 국카스텐'), '크라잉넛');
  assert.equal(name('여전히 소란스럽게 Vol.04 노브레인 with 10CM'), '노브레인');
  assert.equal(name('@WANDERLOCH with 브로콜리너마저 X nib'), '브로콜리너마저');
  assert.equal(name('CHROMA KEY 004: FULL VOLUME [인천]'), null);
  assert.equal(name('제시 골드 (JESSE GOLD) 내한공연'), '제시 골드');
  assert.equal(name('KOREA x JAPAN EXCHANGE CONCERT: 플레이리스트 와와 vol.2'), null);
  assert.equal(name('UNDERCITY presents Nicole Moudaber 니콜 무데이버 내한 공연'), 'Nicole Moudaber 니콜 무데이버');
  assert.equal(classify({ title: 'UNDERCITY presents, Chris Liebing', visit: 1 }, artists).name, 'Chris Liebing', '여는 곳의 이름은 가수가 아니다');
});

test('이름만 같은 다른 가수일 수 있는 공연을 가려낸다', (t) => {
  const artists = loadArtists(tempDb(t));
  const known = new Map(artists.map((a) => [a.name, a]));
  const cases = [
    ['유리 로즈 콘서트', {}, /‘유리 로즈’일 수 있어요/],
    ['유리 콘서트', {}, null],
    ['유리 로즈 콘서트', { players: '유리, 김민준 등' }, null],
    ['유리 (YURI) 로즈 콘서트', {}, null],
    ['리사 오노 내한공연', { visit: 1 }, /해외 가수/],
    ['부활 장성 콘서트 [장성]', {}, null],
    ['CITY OF ONF : DAY and NIGHT', {}, null],
    ['캣츠아이 첫 단독 내한공연 [서울]', { visit: 1 }, null],
    ['Mass Of The Fermenting Dregs World Tour: Iwaou with Dabda [서울]', { visit: 1 }, /해외 가수/],
    ['King Gnu CEN+RAL Tour [서울]', { visit: 0 }, /내한 표시가 없어요/],
    ['King Gnu CEN+RAL Tour [서울]', { visit: 0, organizer: null }, null],
    ['김경현 콘서트: 부활', { players: '김경현' }, /다른 출연자 ‘김경현’/],
    ['임창정 콘서트: 트롯플래닛', { players: '임창정' }, null],
  ];
  for (const [title, more, why] of cases) {
    const row = { id: 'A', title, visit: 0, players: '', organizer: '공연기획사', start_date: '2027-01-10', end_date: '2027-01-10', venue: '홀', ...more };
    const found = classify(row, artists);
    const { questions, stopped } = findDoubts({ shows: [{ ...row, artist: found.name, category: found.category }], openings: [], known, answers: [] });
    if (why) assert.match(questions[0]?.why ?? '', why, title);
    else assert.deepEqual(questions, [], title);
    assert.equal(stopped.has('A'), Boolean(why), title);
  }
});

test('이름이 맞다고 하면 같은 회사가 여는 공연까지 풀고, 아니라고 하면 그 공연만 계속 뺀다', (t) => {
  const db = tempDb(t);
  addShow(db, 'A', '유리 로즈 콘서트 [서울]', { organizer: '장미기획, 부산문화회관' });
  addShow(db, 'B', '유리 로즈 콘서트 [부산]', { start: '2027-01-11', organizer: '장미기획' });
  addShow(db, 'C', '유리 로즈 콘서트 [대구]', { start: '2027-01-12', organizer: '다른기획' });
  const key = (id) => `name:${id}:유리`;
  assert.deepEqual(names(questionsOf(db)), [['name', 'A'], ['name', 'B'], ['name', 'C']]);
  answerTo(db, { key: key('A'), answer: 'yes' }, NOW);
  assert.deepEqual([...readDoubts(db).stopped], ['C']);
  answerTo(db, { key: key('C'), answer: 'no' }, NOW);
  assert.deepEqual(questionsOf(db), []);
  assert.deepEqual([...readDoubts(db).stopped], ['C'], '묻지 않지만 글에는 쓰지 않는다');
  takeBack(db, key('A'));
  assert.deepEqual(names(questionsOf(db)), [['name', 'A'], ['name', 'B']], '되돌리면 다시 묻는다');
  assert.throws(() => answerTo(db, { key: key('A'), answer: 'kopis' }, NOW), /고를 수 없는/);
  assert.throws(() => answerTo(db, { key: 'name:없음:유리', answer: 'yes' }, NOW), /그사이 풀린/);
});

test('KOPIS와 티켓 소식의 날짜나 장소가 다르면 둘 다 멈추고, 맞는 쪽을 고르면 그쪽만 쓴다', (t) => {
  const db = tempDb(t);
  addShow(db, 'K', '아이유 콘서트', { start: '2027-01-05', venue: '아르코 꿈밭극장 아르코꿈밭극장' });
  const notice = (id, title, when, venue = '아르코꿈밭극장') => addOpening(db, id, title, { when, venue });
  notice('same', '아이유 콘서트', '1.4(월)–5(화)');
  notice('far', '아이유 콘서트', '1.20(수)');
  notice('more', '아이유 콘서트 추가 공연', '1.6(수)');
  notice('city', '아이유 콘서트 부산', '1.6(수)', '벡스코');
  notice('blank', '아이유 콘서트', null);
  assert.deepEqual(questionsOf(db), [], '맞거나, 다른 공연이거나, 알 수 없는 것은 묻지 않는다');

  notice('off', '아이유 콘서트', '1.6(수)');
  assert.deepEqual(names(questionsOf(db)), [['clash', 'K']]);
  assert.deepEqual([...readDoubts(db).stopped], ['K', 'off']);
  const key = 'clash:K:off';
  answerTo(db, { key, answer: 'site' }, NOW);
  assert.deepEqual([...readDoubts(db).stopped], ['K']);
  takeBack(db, key);
  answerTo(db, { key, answer: 'both' }, NOW);
  assert.deepEqual([...readDoubts(db).stopped], []);

  db.exec("DELETE FROM openings WHERE id <> 'off'");
  db.exec("UPDATE shows SET start_date = '2027-01-07', end_date = '2027-01-07' WHERE id = 'K'");
  assert.deepEqual(names(questionsOf(db)), [['clash', 'K']], '대답한 뒤에 날짜가 또 바뀌면 다시 묻는다');
  db.exec("UPDATE shows SET start_date = '2027-01-06', end_date = '2027-01-06' WHERE id = 'K'");
  assert.deepEqual(questionsOf(db), [], 'KOPIS가 고치면 저절로 풀린다');
  db.exec("UPDATE openings SET venue = '벡스코' WHERE id = 'off'");
  assert.deepEqual(names(questionsOf(db)), [['clash', 'K']], '날짜는 같은데 장소가 다르다');
});

/** 대중음악 공연만 주는 KOPIS. list와 details를 바꿔 가며 쓴다. edited는 지난번에 받은 뒤로 고친 공연 */
function fakeKopis(list, details = {}) {
  const row = (r) => ({ start: '2027-01-10', venue: '벡스코', area: '부산광역시', openRun: false, ...r, end: r.end ?? r.start ?? '2027-01-10' });
  const kopis = { pause: 0, asked: [], list, details, edited: [] };
  kopis.listRanks = async () => [];
  kopis.listShows = async (key, field, today, days, { after } = {}) => (field === 'music' ? kopis.list.filter((r) => !after || kopis.edited.includes(r.id)).map(row) : []);
  kopis.getShow = async (key, id) => {
    kopis.asked.push(id);
    if (kopis.details[id] === null) return null;
    return { times: '', booking: [], cast: '', organizer: '공연기획사', ...row(kopis.list.find((r) => r.id === id) ?? { id }), ...kopis.details[id] };
  };
  return kopis;
}

test('날짜, 시각, 장소가 바뀌면 적어 두고, 장소를 더 자세히 적었을 뿐이면 넘어간다', async (t) => {
  const db = tempDb(t);
  const kopis = fakeKopis([{ id: 'A', title: '아이브 콘서트' }], { A: { venue: '벡스코 오디토리움', times: '일요일(17:00)' } });
  const run = (hours) => collect({ db, secrets: KEYS, now: new Date(NOW.getTime() + hours * 3600000), kopis, sites: {} });
  const changes = () => db.prepare('SELECT fact, old_value, new_value FROM changes ORDER BY id').all().map((c) => Object.values(c));
  await run(0);
  await run(1);
  assert.deepEqual([changes(), kopis.asked], [[], ['A']]);

  kopis.list = [{ id: 'A', title: '아이브 콘서트', start: '2027-01-17' }];
  kopis.details.A = { venue: '사직실내체육관', times: '일요일(18:00)' };
  await run(2);
  assert.deepEqual(changes(), [['날짜', '1.10(일)', '1.17(일)'], ['시각', '17:00', '18:00'], ['장소', '벡스코 오디토리움', '사직실내체육관']], '날짜가 바뀌면 나머지도 바로 다시 읽는다');
  kopis.details.A = { venue: '사직실내체육관', times: '일요일(19:00)' };
  await run(3);
  assert.equal(changes().length, 3);
  kopis.edited = ['A'];
  await run(6);
  assert.deepEqual(changes().at(-1), ['시각', '18:00', '19:00'], '시각만 바뀌어도 KOPIS가 고쳤다고 하면 바로 다시 읽는다');
});

test('이미 알린 공연이 KOPIS에서 사라지면 한 번 더 확인한 뒤에 알리고, 다른 번호로 다시 올라왔으면 그 공연으로 잇는다', async (t) => {
  const { db, x, account, run, round } = await setup(t);
  addShow(db, 'gone', '아이브 콘서트 [부산]');
  addShow(db, 'late', '아이브 콘서트 [서울]', { start: '2027-01-11', venue: '고척스카이돔' });
  addShow(db, 'moved', '아이브 콘서트 [대구]', { start: '2027-01-12', venue: '엑스코 컨벤션홀' });
  await run();
  assert.deepEqual(facts(db).map((f) => [f.id, f.name, f.facts.날짜]), [['gone', 'IVE', '1.10(일)'], ['late', 'IVE', '1.11(월)'], ['moved', 'IVE', '1.12(화)']]);
  addShow(db, 'quiet', '세븐틴 콘서트');

  const kopis = fakeKopis([{ id: 'new', title: '에스파 콘서트' }, { id: 'again', title: '아이브 콘서트 [대구]', start: '2027-01-12', venue: '엑스코' }],
    { gone: null, moved: null, late: { title: '아이브 콘서트 [서울]', start: '2027-08-01', end: '2027-08-01', venue: '고척스카이돔' } });
  const take = async (time) => { kopis.asked = []; await collect({ db, secrets: KEYS, now: at(time), kopis, sites: {} }); return kopis.asked; };
  assert.deepEqual(await take('2026-12-29 15:00'), ['gone', 'late', 'moved', 'new', 'again'], '알리지 않은 공연은 묻지 않고 지운다');
  assert.deepEqual(db.prepare('SELECT id, start_date FROM shows ORDER BY id').all().map((s) => Object.values(s)), [['again', '2027-01-12'], ['gone', '2027-01-10'], ['late', '2027-08-01'], ['new', '2027-01-10']], '멀리 밀린 공연은 새 날짜로 남긴다');
  assert.deepEqual([facts(db).map((f) => f.id), JSON.parse(lastPost(db).items)], [['gone', 'late', 'again'], ['gone', 'late', 'moved', 'again']]);
  assert.deepEqual([[...readDoubts(db).stopped], questionsOf(db)], [['gone'], []], '글에는 쓰지 않지만 묻지도 않는다');

  saveAccount(db, account, { times: ['12:00'] });
  await round('2026-12-29 16:00');
  assert.equal(x.posts.at(-1).text, '📢 일정이 바뀌었어요\n\n아이브 콘서트 [서울]\n날짜 1.11(월) → 8.1(일)\n\n자료 KOPIS', '한 번 안 보인 것으로는 알리지 않는다');
  const sent = x.posts.length;
  assert.equal((await take('2026-12-29 18:00'))[0], 'gone');
  await round('2026-12-29 18:00');
  await round('2026-12-29 19:00');
  assert.equal(x.posts.length, sent + 1);
  assert.equal(x.posts.at(-1).text, '📢 일정에서 빠진 공연이 있어요\n\n아이브 콘서트 [부산]\n1.10(일) 벡스코 오디토리움 일정에서 빠짐\n\n취소나 연기일 수 있으니 예매처에서 확인해 주세요\n자료 KOPIS');
  assert.equal(x.posts.at(-1).reply.in_reply_to_tweet_id, x.posts[0].id);
  assert.ok(!(await take('2026-12-29 21:00')).includes('gone'), '내려간 것을 확인한 공연은 더 묻지 않는다');
  kopis.list.push({ id: 'gone', title: '아이브 콘서트 [부산]' });
  await take('2026-12-30 09:00');
  assert.deepEqual([...readDoubts(db).stopped], [], '다시 올라오면 전처럼 쓴다');
});

/** 뉴스 하나만 주는 곳. lines는 그 기사를 열었을 때의 글 */
const newsOf = (title, lines, url = 'https://n.test/1') => ({
  news: { name: '연예 뉴스', read: { pause: 0, listNews: async () => ({ rows: [{ title, url, written: '2026-12-29', source: '어느신문 보도' }], missed: [] }), readNews: async () => lines } },
});

test('뉴스에서 미뤄진 것을 알게 되면 알린 글에 댓글을 달고, 새 날짜가 나오면 그것도 알린다', async (t) => {
  const { db, x, account, run, round } = await setup(t);
  addShow(db, 'A', '아이브 콘서트');
  await run();
  saveAccount(db, account, { times: ['12:00'] });
  addOpening(db, 'T', '아이브 콘서트', { when: '1.10(일)' });
  await collect({ db, secrets: {}, shows: false, now: at('2026-12-29 18:00'), sites: newsOf('아이브 부산 콘서트 연기', ['오는 1월 10일 벡스코에서 열릴 예정이던 공연이 미뤄졌다.']) });
  assert.deepEqual([[...readDoubts(db).stopped], questionsOf(db)], [['A', 'T'], []], '그 공연의 티켓 소식도 멈춘다');
  await round('2026-12-29 18:00');
  await round('2026-12-29 19:00');
  assert.equal(x.posts.length, 2);
  assert.equal(x.posts[1].text, '📢 미뤄진 공연이 있어요\n\n아이브 콘서트\n1.10(일) 벡스코 오디토리움 연기\n\n예매한 표는 예매처 안내를 확인해 주세요\n출처 어느신문 보도 12.29');
  assert.equal(x.posts[1].reply.in_reply_to_tweet_id, x.posts[0].id);

  db.exec("UPDATE shows SET start_date = '2027-03-14', end_date = '2027-03-14' WHERE id = 'A'");
  await round('2026-12-29 20:00');
  assert.equal(x.posts.at(-1).text, '📢 일정이 바뀌었어요\n\n아이브 콘서트\n날짜 1.10(일) → 3.14(일)\n\n자료 KOPIS');
  assert.deepEqual([[...readDoubts(db).stopped], facts(db)[0].said], [[], undefined]);
});

test('어느 공연의 취소인지 모르면 멈추고 묻고, 스스로 찾은 취소도 아니라고 하면 푼다', async (t) => {
  const { db, x, account, run, round } = await setup(t);
  addShow(db, 'A', '아이브 콘서트 [부산]');
  addShow(db, 'B', '아이브 콘서트 [울산]', { start: '2027-01-17', venue: '울산문화예술회관' });
  await run();
  saveAccount(db, account, { times: ['12:00'] });
  await collect({ db, secrets: {}, shows: false, now: at('2026-12-29 18:00'), sites: newsOf('아이브 콘서트 취소', []) });
  assert.deepEqual(names(questionsOf(db)), [['gone', 'A'], ['gone', 'B']]);
  answerTo(db, { key: 'gone:A', answer: 'on' }, at('2026-12-29 18:10'));
  answerTo(db, { key: 'gone:B', answer: 'off' }, at('2026-12-29 18:10'));
  await round('2026-12-29 19:00');
  assert.match(x.posts.at(-1).text, /^📢 취소된 공연이 있어요\n\n아이브 콘서트 \[울산\]\n1\.17\(일\) 울산문화예술회관 취소\n\n환불은 예매처 안내를 확인해 주세요\n출처 어느신문 보도 12\.29$/);
  assert.deepEqual([...readDoubts(db).stopped], ['B']);

  await collect({ db, secrets: {}, shows: false, now: at('2026-12-30 09:00'), sites: newsOf('아이브, 1월 10일 부산 콘서트 취소', [], 'https://n.test/2') });
  assert.match(questionsOf(db)[0].why, /^그대로 열린다고 대답한 뒤에/);
  answerTo(db, { key: 'gone:A', answer: 'off' }, at('2026-12-30 09:10'));
  assert.deepEqual([...readDoubts(db).stopped], ['A', 'B']);
  answerTo(db, { key: 'gone:A', answer: 'on' }, at('2026-12-30 09:20'));
  assert.deepEqual([...readDoubts(db).stopped], ['B'], '이미 취소로 본 공연도 풀 수 있다');
});

test('의심스러운 공연은 대답할 때까지 건너뛰고, 그날 글은 다음 소식으로 올린다', async (t) => {
  const { db, run } = await setup(t, { live: false });
  addShow(db, 'odd', '유리 로즈 콘서트', { start: '2027-01-02' });
  addShow(db, 'fine', '아이브 콘서트', { start: '2027-01-20' });
  await run();
  assert.deepEqual(JSON.parse(lastPost(db).items), ['fine']);
  answerTo(db, { key: 'name:odd:유리', answer: 'yes' }, NOW);
  db.exec('DELETE FROM posts');
  await run();
  assert.deepEqual(JSON.parse(lastPost(db).items), ['odd']);
});

test('올리기 직전에 모음 글의 공연도 모두 다시 확인해서, 사라졌거나 의심스러워진 것은 뺀다', async (t) => {
  const { db, account, run } = await setup(t, { live: false });
  saveAccount(db, account, { times: ['12:00'] });
  const titles = ['아이브 콘서트', '에스파 콘서트', '세븐틴 콘서트', '유리 콘서트'];
  titles.forEach((title, i) => addShow(db, `S${i}`, title, { start: '2026-12-31', checked: null }));
  const asked = [];
  const show = async (key, id) => {
    asked.push(id);
    if (id === 'S0') return null;
    return kopisOf(db, id, id === 'S3' ? { title: '유리 로즈 콘서트' } : id === 'S1' ? { venue: '새 공연장' } : {});
  };
  assert.equal((await run({ show })).result, 'posted');
  assert.deepEqual(asked.toSorted(), ['S0', 'S1', 'S2', 'S3'], '한 번씩만 묻는다');
  assert.deepEqual([lastPost(db).kind, JSON.parse(lastPost(db).items).toSorted()], ['list', ['S1', 'S2']]);
  assert.match(lastPost(db).main_text, /새 공연장/);
});

test('올리기 직전에 KOPIS가 답하지 않아도 전에 읽은 대로 올리고, 방금 답하지 않은 KOPIS에는 묻지 않는다', async (t) => {
  const { db, run } = await setup(t, { live: false });
  ['아이브 콘서트', '아이브 콘서트 [서울]'].forEach((title, i) => addShow(db, `S${i}`, title, { start: `2027-01-1${i}`, checked: null }));
  const asked = [];
  const down = async (key, id) => {
    asked.push(id);
    if (id === 'S0') return kopisOf(db, id, { venue: '새 공연장' });
    throw new RemoteError('KOPIS가 요청을 막고 있어요.', { retry: true });
  };
  assert.equal((await run({ show: down })).result, 'posted');
  assert.deepEqual(asked, ['S0', 'S1'], '같은 공연을 되풀이해서 묻지 않는다');
  assert.match(lastPost(db).main_text, /새 공연장/, '그 전에 받은 답은 쓴다');

  db.exec('DELETE FROM posts; UPDATE shows SET checked_at = NULL');
  assert.equal((await run({ show: down }, at('2026-12-29 12:20'))).result, 'posted');
  assert.equal(asked.length, 2, '조금 전에 답하지 않았으면 묻지 않는다');
  db.exec('DELETE FROM posts');
  assert.equal((await run({ show: down }, at('2026-12-29 12:30'))).result, 'posted');
  assert.equal(asked.length, 4);
});

test('이미 올린 글의 일정이 바뀌면 그 글에 댓글로 한 번만 알린다', async (t) => {
  const { db, x, round } = await setup(t);
  addShow(db, 'A', '아이브 콘서트', { times: '일요일(17:00)' });
  await round('2026-12-29 12:00');
  assert.equal(x.posts.length, 1);
  await round('2026-12-29 13:00');
  assert.equal(x.posts.length, 1, '그대로면 아무것도 달지 않는다');

  db.exec("UPDATE shows SET start_date = '2027-01-17', end_date = '2027-01-17', times = '일요일(18:00)', venue = '사직실내체육관' WHERE id = 'A'");
  x.plan = ['saved-then-drop'];
  await round('2026-12-29 14:00');
  await round('2026-12-29 15:00');
  await round('2026-12-29 16:00');
  assert.equal(x.posts.length, 2, '올라갔는지 모르게 끊겨도 두 번 달지 않는다');
  assert.equal(x.posts[1].reply.in_reply_to_tweet_id, x.posts[0].id);
  assert.equal(x.posts[1].text, '📢 일정이 바뀌었어요\n\n아이브 콘서트\n날짜 1.10(일) → 1.17(일)\n장소 벡스코 오디토리움 → 사직실내체육관\n시각 17:00 → 18:00\n\n자료 KOPIS');
  assert.equal(x.posts[1].paid_partnership, undefined);
  const [fix] = JSON.parse(lastPost(db).fixes);
  assert.deepEqual([fix.at, fix.id], ['2026-12-29 14:00', x.posts[1].id]);
  assert.equal(facts(db)[0].facts.날짜, '1.17(일)');
});

test('티켓이 열리는 시각이 바뀌어도 알리고, 이미 열린 티켓은 넘어간다', async (t) => {
  const { db, x, round } = await setup(t);
  addOpening(db, 'T', '아이브 콘서트');
  await round('2026-12-29 12:00');
  assert.deepEqual(facts(db).map((f) => [f.kind, f.until, f.facts]), [['open', '2026-12-30 20:00', { 선예매: '', '티켓 오픈': '12.30(수) 20:00' }]]);
  db.exec("UPDATE openings SET open_at = '2026-12-31 14:00'");
  await round('2026-12-30 21:00');
  assert.equal(x.posts.filter((p) => p.text.startsWith('📢')).length, 0, '알린 시각이 이미 지났다');
  await round('2026-12-30 15:00');
  assert.equal(x.posts.at(-1).text, '📢 티켓 오픈 시각이 바뀌었어요\n\n아이브 콘서트\n티켓 오픈 12.30(수) 20:00 → 12.31(목) 14:00');
});

test('두 실행이 한꺼번에 돌아도, 상품 댓글이 아직 안 달렸어도 바로잡는 댓글은 하나만 단다', async (t) => {
  const { db, x, round } = await setup(t);
  addShow(db, 'A', '아이브 콘서트');
  db.prepare("INSERT INTO links (name, url, platform, artist, created_at) VALUES ('응원봉', 'https://link.coupang.com/a/abc', 'coupang', 'IVE', '')").run();
  x.plan = ['ok', 'drop', 'drop'];
  await round('2026-12-29 12:00');
  const { status, send_key: key } = lastPost(db);
  assert.deepEqual([status, key.startsWith('reply-')], ['reply_failed', true]);
  db.exec("UPDATE shows SET start_date = '2027-01-17', end_date = '2027-01-17' WHERE id = 'A'; UPDATE accounts SET resting = 0");
  const before = x.posts.length;
  writeFixes(db, at('2026-12-29 13:00'));
  writeFixes(db, at('2026-12-29 13:00'));
  const send = () => sendFixes({ db, secrets: () => KEYS, log: () => {}, now: () => at('2026-12-29 13:00'), deps: { publisher: () => createX(KEYS, { ...x.token, until: Date.now() + 3600000 }, { base: x.base }) } });
  await Promise.all([send(), send()]);
  assert.deepEqual(x.posts.slice(before).map((p) => p.text.split('\n')[0]), ['📢 일정이 바뀌었어요']);
  assert.equal(lastPost(db).send_key, key, '달다 만 상품 댓글의 표시는 그대로 둔다');
});

test('못 단 댓글은 다음에 다시 달고, 공연이 지나면 그만둔다', async (t) => {
  const { db, x, account, round } = await setup(t);
  addShow(db, 'A', '아이브 콘서트');
  await round('2026-12-29 12:00');
  db.exec("UPDATE shows SET start_date = '2027-01-17', end_date = '2027-01-17' WHERE id = 'A'");
  x.plan = ['drop'];
  await round('2026-12-29 13:00');
  const fix = () => JSON.parse(lastPost(db).fixes)[0];
  assert.deepEqual([x.posts.length, fix().id, fix().until], [1, null, '2027-01-17 23:59']);
  assert.ok(fix().error);
  saveAccount(db, account, { resting: true });
  await round('2026-12-29 14:00');
  assert.equal(x.posts.length, 1, '쉬는 계정에는 달지 않는다');
  saveAccount(db, account, { resting: false, mode: 'test', startedAt: '2027-01-17 23:59' });
  await round('2026-12-29 14:00');
  assert.equal(x.posts.length, 1, '시험 모드로 바꾼 계정에도 달지 않는다');
  saveAccount(db, account, { mode: 'live' });
  await round('2027-01-18 09:00');
  assert.equal(x.posts.length, 1, '이미 지난 공연이다');
  await round('2027-01-17 20:00');
  assert.deepEqual([x.posts.length, fix().error], [2, null]);
});

test('바로잡는 댓글은 글자 수 안에 들어오고, 못 실은 것은 남긴다', () => {
  const news = Array.from({ length: 8 }, (_, i) => ({
    kind: 'show', id: String(i), title: `이름이 아주 긴 가수의 전국투어 콘서트 SOMETHING.LIVE ${i} [부산]`, facts: { 날짜: '1.10(일)', 장소: '벡스코 오디토리움' },
    changes: [{ fact: '날짜', from: '1.10(일)', to: '1.17(일)' }, { fact: '장소', from: '벡스코 (BEXCO) 오디토리움', to: '부산문화회관 대극장' }],
  }));
  const hall = { ...news[0], title: '아이브 콘서트', changes: [{ fact: '장소', from: '세종문화회관 (세종문화회관) 대극장', to: '세종문화회관 M씨어터' }] };
  assert.match(composeFix([hall]).text, /\n장소 .+ 대극장 → 세종문화회관 M씨어터\n/, '같은 건물에서 홀만 바뀌면 홀까지 적는다');
  const { text, shown } = composeFix(news);
  assert.ok(weight(text) <= X_LIMIT && shown.length > 0 && shown.length < news.length, text);
  assert.equal(looksLikeUrl(text), false);
  const cancel = { how: 'off', source: 'KOPIS', written: null };
  const [first, second] = news.map((item) => ({ ...item, title: '아이브 콘서트' }));
  const mixed = composeFix([{ ...first, cancel }, second]);
  assert.equal(mixed.shown.length, 2);
  assert.match(mixed.text, /^📢 일정이 바뀌었어요\n\n아이브 콘서트\n1\.10\(일\) 벡스코 오디토리움 취소\n\n아이브 콘서트\n날짜 1\.10\(일\) → 1\.17\(일\)\n장소 .+\n\n환불은 예매처 안내를 확인해 주세요\n자료 KOPIS$/);
  assert.match(composeFix([{ ...news[0], cancel, facts: { 날짜: '1.10(일)' } }]).text, /^📢 취소된 공연이 있어요\n\n.+\n1\.10\(일\) 취소\n/, '한 달 모음에는 장소를 적지 않는다');
  const ticket = { kind: 'open', id: 't', title: '아이브 콘서트', facts: { 선예매: '', '티켓 오픈': '12.30(수) 20:00' }, cancel: { ...cancel, source: 'LG아트센터 공지', written: '2026-12-28' } };
  assert.equal(composeFix([ticket]).text, '📢 취소된 공연이 있어요\n\n아이브 콘서트\n12.30(수) 20:00에 티켓이 열릴 예정이던 공연이에요\n\n환불은 예매처 안내를 확인해 주세요\n출처 LG아트센터 공지 12.28');
});
