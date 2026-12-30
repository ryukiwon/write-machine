// 일정에 곁들이는 말: 가수 소개, 공연에서 눈여겨볼 점, 덕담
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { loadArtists } from '../src/artists.js';
import { composeMain, writeMain } from '../src/compose.js';
import { parseIntros, remarksOn, turnOf, wordsFor } from '../src/remarks.js';
import { X_LIMIT, looksLikeUrl, weight } from '../src/text.js';
import { addDays } from '../src/time.js';
import { showOf, tempDb } from './helpers.js';

const TODAY = '2027-03-10';
const show = (artist, category, title, more) => showOf(artist, category, title, { start_date: '2027-03-13', ...more });
const topicOf = (kind, ...shows) => ({ kind, shows, artist: shows[0].artist, category: shows[0].category });

test('소개는 이름 없이 읽어도 되는 짧은 해요체이고, 노래를 권할 가수는 모두 목록에 있다', (t) => {
  const names = new Set(loadArtists(tempDb(t)).map((a) => a.name));
  const intros = parseIntros(readFileSync(new URL('../src/data/intros.txt', import.meta.url), 'utf8'));
  assert.ok(intros.size > 250);
  for (const [name, { text, songs }] of intros) {
    assert.match(text, /요\.$/, name);
    assert.ok(weight(text) <= 72 && !looksLikeUrl(text), `${name}: ${text}`);
    assert.doesNotMatch(text.replace(/‘[^’]*’/g, ''), /오늘|내일|(?<![가-힣])(?:이번|제가|저는)|다녀왔|봤어요/, name);
    assert.equal(new Set(songs).size, songs.length, name);
    if (songs.length > 1) assert.ok(names.has(name), `${name} 이름이 가수 목록에 없다`);
  }
});

test('말을 곁들여도 공연 정보는 한 줄도 빠지지 않고, 글자 수 안에 들어온다', () => {
  const booking = ['멜론티켓', 'YES24', 'NOL 티켓'].map((name) => ({ name, url: '' }));
  const shows = ['IVE', '임영웅', '후지이 카제', '아무도 모르는 이름'].flatMap((artist) => [1, 2, 3, 6].map((count) => show(artist, 'idol', `${artist} 콘서트: 봄날의 약속 [서울]`, {
    end_date: addDays('2027-03-13', count - 1), times: '토요일(18:00), 일요일(17:00)', venue: '올림픽공원 올림픽홀', booking,
  })));
  let talked = 0;
  for (const one of shows) {
    const write = (turn) => composeMain(topicOf('show', one), { artist: { names: [one.artist] }, today: TODAY, ads: true, turn }).text;
    const plain = write(null);
    for (let turn = 0; turn < 40; turn += 1) {
      const text = write(turn);
      assert.ok(weight(text) <= X_LIMIT, text);
      assert.deepEqual(plain.split('\n').filter((line) => !text.split('\n').includes(line)), [], text);
      if (text !== plain) talked += 1;
    }
  }
  assert.ok(talked > 500, '거의 모든 글에 말이 붙는다');
});

test('공연 자료에 있는 것으로만 말한다', () => {
  const own = (title, more) => remarksOn(show('가수', 'world', title, more)).own.flat();
  assert.deepEqual(own('가수 콘서트'), []);
  assert.match(own('가수 첫 내한공연')[0], /첫 내한/);
  assert.match(own('가수 데뷔 10주년 콘서트')[0], /^10주년을/);
  assert.match(own('가수 앙코르 콘서트')[1], /앙코르/);
  const plain = (more) => remarksOn(show('가수', 'world', '가수 콘서트', more)).plain.flat().join(' ');
  assert.match(plain({ area: '경상남도' }), /경남에서 만날 수 있어/);
  assert.match(plain({ end_date: '2027-03-14' }), /이틀/);
  assert.match(plain({ start_date: '2027-03-12', times: '금요일(20:00)' }), /금요일 저녁/);
  assert.doesNotMatch(plain({ start_date: '2027-03-12', times: '금요일(14:00)' }), /저녁/);
  assert.match(remarksOn(show('해밀턴', 'musical', '해밀턴', { end_date: '2027-06-20' })).plain[0][0], /^6\.20까지/);
});

test('추모 공연에는 밝은 말을 붙이지 않는다', () => {
  for (const title of ['세월호 참사 추모 음악회', '故 김광석 30주기 콘서트', '5·18 민주화운동 기념 음악회']) {
    const topic = topicOf('show', show('음악회', 'classic', title));
    assert.equal(wordsFor(topic, { today: TODAY, turn: 5 }), null, title);
    const write = (turn) => composeMain(topic, { today: TODAY, ads: false, turn }).text;
    assert.equal(write(5), write(null));
  }
});

test('하루 두 번 매일 올려도 같은 덕담이 잇달아 나오지 않고, 그날에 맞는 인사를 한다', () => {
  const near = (day) => topicOf('show', showOf('가수', 'idol', '가수 콘서트', { start_date: addDays(day, 3) }));
  const kinds = {
    가까운공연: near,
    먼공연: (day) => topicOf('show', showOf('가수', 'idol', '가수 콘서트', { start_date: addDays(day, 40) })),
    투어: (day) => topicOf('show', ...['서울특별시', '부산광역시'].map((area) => showOf('가수', 'idol', '가수 콘서트', { start_date: addDays(day, 40), area }))),
    모음: (day) => ({ kind: 'list', shows: [near(day).shows[0]] }), 티켓: () => ({ kind: 'open', events: [{}, {}] }), 노래: () => ({ kind: 'songs', shows: [] }), 준비: () => ({ kind: 'tip' }),
  };
  for (const [name, topicAt] of Object.entries(kinds)) {
    let before;
    for (let day = '2027-01-02'; day < '2027-12-24'; day = addDays(day, 1)) {
      for (const time of ['12:00', '18:00']) {
        const { wish } = wordsFor(topicAt(day), { today: day, turn: turnOf(3, `${day} ${time}`) });
        assert.ok(wish && wish !== before, `${name} ${day} ${time} ${wish}`);
        assert.doesNotMatch(wish, /오늘|내일/);
        before = wish;
      }
    }
  }
  const wish = (today) => wordsFor({ kind: 'tip' }, { today, turn: 0 }).wish;
  assert.deepEqual([wish('2026-12-25'), wish('2026-12-31'), wish('2027-01-01')], ['따뜻한 크리스마스 보내세요!', '올 한 해도 고생 많으셨어요.', '새해 복 많이 받으세요!']);
});

test('노래를 권하는 글에서 상품 링크가 없으면 링크 안내도 뺀다', () => {
  const topic = { kind: 'songs', headline: '오늘은 IVE 노래 어때요?', intro: '소개예요.', songs: ['I AM', 'LOVE DIVE'], shows: [], artist: 'IVE', category: 'idol' };
  const text = composeMain(topic, { artist: { names: ['IVE'], category: 'idol' }, today: TODAY, ads: true, turn: 1 }).text;
  assert.match(text, /\n\n앨범과 준비물 링크는 댓글에 있어요 \(광고\)\n#IVE$/);
  assert.doesNotMatch(writeMain({ topic, text }, { today: TODAY, ads: false }), /링크/);
});
