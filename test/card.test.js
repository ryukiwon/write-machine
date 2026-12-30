import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import test from 'node:test';
import { loadAccounts, putAccount, rulesOf, saveAccount } from '../src/accounts.js';
import { SIZE, TONES, altOf, cardHtml, cardOf, drawCard, findBrowser } from '../src/card.js';
import { loadSamples } from '../src/collect.js';
import { saveSettings } from '../src/db.js';
import { GENRES } from '../src/genres.js';
import { runSlot } from '../src/pipeline.js';
import { createX } from '../src/platforms/x.js';
import { listTopics, readTopicData } from '../src/topics.js';
import { ACCOUNT, KEYS, fakeX, showOf, tempDb, tempDir } from './helpers.js';

const NOW = new Date('2026-12-29T03:00:00Z');
const SLOT = '2026-12-29 12:00';
const TODAY = '2026-12-29';
const cardFor = (topic) => cardOf({ topic: 'show:1', headline: '', ...topic }, { today: TODAY, tone: 'idol' });

test('장르마다 잘 읽히는 두 가지 색이 있다', () => {
  const light = (hex) => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255).map((c) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4))
    .reduce((sum, c, i) => sum + c * [0.2126, 0.7152, 0.0722][i], 0);
  assert.deepEqual(Object.keys(TONES).sort(), Object.keys(GENRES).sort());
  for (const [genre, pair] of Object.entries(TONES)) {
    const [low, high] = pair.map(light).sort((a, b) => a - b);
    assert.ok((high + 0.05) / (low + 0.05) >= 4.5, genre);
  }
});

test('글에 적는 날짜, 시각, 장소를 그림과 그림 설명에도 똑같이 적는다', () => {
  const show = showOf('아이브', 'idol', '아이브 콘서트 [부산]', { start_date: '2027-01-08', end_date: '2027-01-09', times: '금요일(19:30), 토요일(18:00)', area: '부산광역시', venue: '벡스코 오디토리움', booking: [{ name: '멜론티켓' }] });
  const card = cardFor({ kind: 'show', shows: [show] });
  assert.deepEqual([card.name, card.type, card.place, card.stub.big], ['아이브', '콘서트', '부산 벡스코 오디토리움', 'D-10']);
  assert.deepEqual(card.days, [{ big: '1.8', small: '금 19:30' }, { big: '1.9', small: '토 18:00' }]);
  assert.equal(altOf(card), '입장권 모양의 일정 그림. 아이브 콘서트\n1.8 금 19:30, 1.9 토 18:00\n부산 벡스코 오디토리움\nD-10, 멜론티켓, 자료 KOPIS');
  assert.equal(cardFor({ kind: 'show', shows: [show], fresh: true }).stub.big, '새 일정');
  assert.equal(cardFor({ kind: 'text', shows: [] }), null, '직접 쓴 글에는 그릴 것이 없다');
});

test('그림에 넣는 말은 화면을 바꾸는 코드가 되지 못한다', () => {
  const show = showOf('<img src=x onerror=alert(1)>', 'idol', '</main><script>alert(1)</script>');
  const html = cardHtml(cardFor({ kind: 'show', shows: [show] }), { nonce: 'abc' });
  assert.equal(html.match(/<script/g).length, 1);
  assert.doesNotMatch(html, /<img/);
  assert.match(html, /<script nonce="abc">/);
});

test('고를 수 있는 모든 글감을 그릴 수 있고, 같은 글감은 늘 똑같이 그린다', (t) => {
  const db = tempDb(t);
  loadSamples(db, NOW);
  const kinds = new Set();
  for (const data of readTopicData(db, loadAccounts(db).map((a) => rulesOf(db, a)))) {
    for (const topic of listTopics(data, NOW)) {
      const draw = () => cardHtml(cardOf(topic, { today: TODAY, tone: data.rules.categories[0] }));
      kinds.add(topic.kind);
      assert.equal(draw(), draw());
      assert.doesNotMatch(draw(), /undefined|NaN|null/, topic.topic);
      assert.ok(altOf(cardOf(topic, { today: TODAY, tone: 'idol' })).length <= 1000);
    }
  }
  assert.deepEqual([...kinds].sort(), ['show', 'songs', 'tip']);
});

test('모음과 순위, 티켓 소식의 그림에는 글에 실은 것이 한 줄씩 들어간다', () => {
  const shows = ['가', '나', '다'].map((name, i) => showOf(name, 'jpop', `${name} 내한공연`, { start_date: `2027-01-0${7 - i}` }));
  const names = (card) => card.rows.map((r) => `${r.lead} ${r.name}`);
  assert.deepEqual(names(cardFor({ kind: 'list', headline: '다가오는 J-POP 내한 (1.5–1.7)', shows })), ['1.5 다', '1.6 나', '1.7 가']);
  const month = cardFor({ kind: 'month', headline: '1월 내한 공연 3팀', shows: shows.slice(0, 1), everyone: shows.toReversed() });
  assert.deepEqual([names(month), month.name, month.stub.big], [['1.5 다', '1.6 나', '1.7 가'], '1월 내한 공연', '3팀'], '글에 못 실은 팀까지 적는다');
  const tour = cardFor({ kind: 'show', shows: [showOf('가', 'jpop', '가 내한공연', { area: '부산광역시', venue: '벡스코 오디토리움' }), shows[0]], rest: 2 });
  assert.deepEqual([names(tour), tour.rest, tour.stub.lines[0]], [['1.5 부산', '1.7 서울'], '외 2건', '공연 4건']);
  const ranks = [{ rank: 1, name: '캣츠', start: '2026-12-05', end: '2027-03-14', area: '서울특별시' }];
  const rank = cardFor({ kind: 'rank', headline: '최근 한 주 뮤지컬 예매 순위', shows: [], ranks, from: '2026-12-22', to: '2026-12-28' });
  assert.deepEqual([names(rank), rank.rows[0].side, rank.stub.big], [['1 캣츠'], '12.5–3.14', '12.22–28']);
  assert.match(rank.stub.lines.join(' '), /발권 기준 .*다를 수 있어요 자료 KOPIS/, 'KOPIS가 순위를 쓸 때 밝히라고 한 것');
  const event = (artist, at) => ({ artist, title: `${artist} 콘서트`, category: 'idol', sites: ['멜론티켓'], showWhen: '1.30(토)', venue: 'KSPO DOME', times: [{ at }] });
  const open = cardFor({ kind: 'open', shows: [], events: [event('아이브', '2026-12-30 20:00')] });
  assert.deepEqual([open.name, open.days, open.stub], ['아이브 콘서트', [{ big: '20:00', small: '12.30 수' }], { big: '내일', lines: ['공연 1.30(토)', 'KSPO DOME', '시각은 바뀔 수 있어요'] }]);
  assert.deepEqual(names(cardFor({ kind: 'open', shows: [], events: [event('아이브', '2026-12-29 20:00'), event('엔시티', '2026-12-30 18:00')] })), ['20:00 아이브', '18:00 엔시티']);
});

test('창을 띄우지 않고 정해진 크기의 그림 파일을 만든다', { skip: !findBrowser() && '엣지도 크롬도 없어요' }, async (t) => {
  const file = join(tempDir(t), '1.png');
  await drawCard(cardFor({ kind: 'show', shows: [showOf('아이브', 'idol', '아이브 콘서트')] }), file);
  const png = readFileSync(file);
  assert.deepEqual([png.readUInt32BE(16), png.readUInt32BE(20)], [SIZE.width, SIZE.height]);
});

/** 그림을 켠 계정 하나. 브라우저는 띄우지 않고 그린 척만 한다. */
async function setup(t, { draw } = {}) {
  const [db, cards, x] = [tempDb(t, { pictures: true }), tempDir(t), await fakeX(t)];
  loadSamples(db, NOW);
  db.exec('UPDATE shows SET sample = 0');
  const account = putAccount(db, { name: '시험 계정', categories: Object.keys(GENRES), times: ['12:00'] }, NOW);
  saveAccount(db, account, { mode: 'live', via: 'api', x: ACCOUNT });
  saveSettings(db, { collect: { kopis: { ok: true, at: NOW.toISOString(), count: 40, matched: 40 } } });
  const deps = {
    cards, draw: draw ?? (async (card, file) => writeFileSync(file, `그림 ${card.name}`)), collect: async () => {},
    publisher: () => createX(KEYS, { ...x.token, until: Date.now() + 3600000 }, { base: x.base }),
  };
  const run = async () => (await runSlot({ db, secrets: {}, account, slot: SLOT, now: () => NOW, delays: [1, 1], deps })).result;
  const post = () => db.prepare('SELECT * FROM posts').get();
  const note = (id) => JSON.parse(post().steps).find((s) => s.id === id).note;
  return { x, run, post, note };
}

test('그림과 그림 설명을 먼저 올리고 글에 붙인다', async (t) => {
  const { x, run, post, note } = await setup(t);
  assert.equal(await run(), 'posted');
  const [picture] = x.pictures;
  assert.match(String(picture.bytes), /^그림 /);
  assert.equal(picture.alt, post().alt);
  assert.deepEqual(x.posts[0].media, { media_ids: [picture.id] });
  assert.equal(post().picture, `${post().id}.png`);
  assert.equal(post().cost.toFixed(3), '0.020');
  assert.match(note('write'), /그림 1장$/);
});

test('그림을 못 그리거나 X가 그림을 받지 않아도 글은 올린다', async (t) => {
  const broken = await setup(t, { draw: async () => { throw new Error('엣지가 없어요'); } });
  assert.equal(await broken.run(), 'posted');
  assert.equal(broken.x.posts[0].media, undefined);
  assert.equal(broken.post().picture, null);
  assert.match(broken.note('write'), /그림은 못 그렸어요 \(엣지가 없어요\)$/);

  const refused = await setup(t);
  refused.x.uploads = [{ status: 400, body: { detail: 'bad image' } }];
  assert.equal(await refused.run(), 'posted');
  assert.equal(refused.x.posts[0].media, undefined);
  assert.equal(refused.post().cost.toFixed(3), '0.015');
  assert.match(refused.note('post'), /그림은 못 올렸어요 \(X가 거절했어요: bad image\)$/);

  const shaky = await setup(t);
  shaky.x.uploads = [{ status: 503, body: {} }];
  assert.equal(await shaky.run(), 'posted');
  assert.ok(shaky.x.posts[0].media, '잠깐의 문제면 한 번 더 올려 본다');
});

test('그림이 붙은 글도 보내다 끊겼을 때 두 번 올라가지 않는다', async (t) => {
  const { x, run } = await setup(t);
  x.plan = ['saved-then-drop'];
  assert.equal(await run(), 'posted');
  assert.equal(x.posts.length, 1);
});
