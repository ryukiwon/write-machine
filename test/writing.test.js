// 고른 글감을 글로 쓰고 상품 링크를 붙이는 부분
import assert from 'node:assert/strict';
import test from 'node:test';
import { loadArtists } from '../src/artists.js';
import { loadSamples } from '../src/collect.js';
import { DISCLOSURE, composeMain, composeReply, datesOf, writeMain } from '../src/compose.js';
import { addLink, fillFromCoupang, goodsSearch, pickLinks } from '../src/products.js';
import { X_LIMIT, weight } from '../src/text.js';
import { shortArea, shortVenue } from '../src/venues.js';
import { fakeApi, showOf, tempDb } from './helpers.js';

const NOW = new Date('2026-12-28T00:00:00Z');

function setup(t) {
  const db = tempDb(t);
  loadSamples(db, NOW);
  return { db, artists: new Map(loadArtists(db).map((a) => [a.name, a])) };
}

test('모든 예시 공연을 한 건씩 써도 글자 수 안에 들어온다', (t) => {
  const { db, artists } = setup(t);
  for (const row of db.prepare('SELECT * FROM shows WHERE artist IS NOT NULL').all()) {
    const { text } = composeMain({ kind: 'show', shows: [{ ...row, booking: JSON.parse(row.booking) }] }, { artist: artists.get(row.artist), today: '2026-12-28', ads: true });
    assert.ok(weight(text) <= X_LIMIT, text);
    assert.match(text, /자료 KOPIS/);
  }
});

test('첫 줄에는 공연 종류를 한 번만 적고, 모르는 이름에는 장르 해시태그를 단다', () => {
  const lines = (show, artist) => { const { text, headline } = composeMain({ kind: 'show', shows: [show] }, { artist, today: '2026-12-29', ads: false }); return [headline, text.split('\n')[0], text.split('\n').at(-1)]; };
  const cases = [
    ['777 Festival', 'festival', '777 Festival vol.7', '777 Festival', '#페스티벌'],
    ['광주힙합페스티벌', 'hiphop', '광주힙합페스티벌', '광주힙합페스티벌', '#콘서트일정'],
    ['패밀리 재즈', 'jazz', '패밀리 재즈 콘서트: 재즈로 듣는 지브리', '패밀리 재즈 콘서트', '#콘서트일정'],
    ['TETRAPOD', 'world', 'TETRAPOD: Intermingle', 'TETRAPOD 공연', '#내한공연'],
    ['호란', 'band', '낙동아트센터 개관1주년 페스티벌, 호란 with friends', '호란 공연', '#콘서트일정'],
    ['WONDER ATTACK', 'idol', 'WONDER ATTACK DEBUT SHOWCASE: DEAR TOMORROW', 'WONDER ATTACK 쇼케이스', '#콘서트일정'],
  ];
  for (const [artist, category, title, headline, tag] of cases) {
    assert.deepEqual(lines(showOf(artist, category, title)), [headline, `🎤 ${headline} D-7`, tag]);
  }
  assert.equal(lines(showOf('N.Flying', 'idol', 'N.Flying LIVE'), { names: ['N.Flying'] })[2], '#NFlying');
  // 여러 날 하는 뮤지컬과 연극은 막이 오르는 날을 알린다.
  assert.deepEqual(lines(showOf('해밀턴', 'musical', '해밀턴 내한공연 (Musical HAMILTON) [서울]', { end_date: '2027-03-20' })), ['뮤지컬 해밀턴', '🎭 뮤지컬 해밀턴 개막 D-7', '#뮤지컬']);
  assert.deepEqual(lines(showOf('러브레터', 'play', '러브레터 [부산]')), ['연극 러브레터', '🎭 연극 러브레터 D-7', '#연극']);
  assert.deepEqual(lines(showOf('바리톤 정 경 리사이틀', 'classic', '바리톤 정 경 리사이틀: Anti-Aging')), ['바리톤 정 경 리사이틀', '🎤 바리톤 정 경 리사이틀 D-7', '#클래식']);
});

test('모음 글에는 공연장과 긴 기간을 줄여서 한 줄로 싣는다', () => {
  const stage = (name, start, end, venue) => showOf(name, 'musical', name, { field: 'musical', start_date: start, end_date: end, venue });
  const shows = [
    stage('해밀턴', '2027-01-21', '2027-03-20', '세종문화회관 세종대극장'),
    stage('광화문 연가', '2027-01-02', '2027-01-03', '경기아트센터 대극장'),
    stage('모차르트!', '2027-01-16', '2027-03-14', '예술의전당 [서울] 오페라극장'),
  ];
  const { text } = composeMain({ kind: 'list', headline: '1월 개막 뮤지컬', shows, tag: '#뮤지컬' }, { today: '2026-12-28', ads: false });
  const lines = text.split('\n').filter((line) => line.includes(' · ')).map((line) => line.replace(/ \[[^\]]+\]$/, ''));
  assert.deepEqual(lines, ['1.2(토)–3(일) 광화문 연가 · 경기아트센터', '1.16–3.14 모차르트! · 예술의전당', '1.21–3.20 해밀턴 · 세종문화회관']);
  assert.equal(shortVenue('블루스퀘어 신한카드홀'), '블루스퀘어 신한카드홀');
});

test('전용 상품은 장르에 맞는 말로 찾고, 행사에는 찾지 않는다', (t) => {
  const { artists } = setup(t);
  assert.equal(goodsSearch(artists.get('IVE')), '아이브 공식 응원봉');
  assert.equal(goodsSearch(artists.get('임영웅')), '임영웅 앨범');
  assert.equal(goodsSearch(artists.get('PIXEL PARTY')), null);
  assert.equal(goodsSearch(undefined), null);
});

test('요일별 시각을 날짜에 맞추고, 공연이 없는 날은 뺀다', () => {
  const show = { start_date: '2027-01-14', end_date: '2027-01-17', times: '목요일(19:30), 토요일 ~ 일요일(19:00)' };
  assert.deepEqual(datesOf(show).map((d) => `${d.date} ${d.times}`), ['2027-01-14 19:30', '2027-01-16 19:00', '2027-01-17 19:00']);
  assert.equal(datesOf({ ...show, times: '금요일(20:00)' }), null);
  assert.deepEqual(datesOf({ start_date: '2027-01-01', end_date: '2027-01-02', times: '공휴일(18:00), 토요일(17:00)' }).map((d) => d.times[0]), ['18:00', '17:00']);
});

test('지역 이름은 흔히 쓰는 대로 줄인다', () => {
  const areas = ['서울특별시', '부산광역시', '세종특별자치시', '전남광주통합특별시', '전북특별자치도', '경기도', '충청북도', '경상남도'];
  assert.deepEqual(areas.map(shortArea), ['서울', '부산', '세종', '전남광주', '전북', '경기', '충북', '경남']);
});

test('댓글은 광고 표시로 시작하고 한 곳의 링크만 싣는다', (t) => {
  const { db } = setup(t);
  addLink(db, { name: '아이브 공식 응원봉', url: 'https://link.coupang.com/a/one', artist: 'IVE' });
  addLink(db, { name: '콘서트 망원경', url: 'https://link.coupang.com/a/two' });
  addLink(db, { name: '보조배터리', url: 'https://toss.im/_m/three' });
  const reply = composeReply(pickLinks(db, 'IVE', 1));
  assert.ok(reply.text.startsWith(DISCLOSURE.coupang));
  assert.match(reply.text, /응원봉[\s\S]*망원경/);
  assert.doesNotMatch(reply.text, /toss/);
  assert.ok(weight(reply.text) <= X_LIMIT);
  assert.equal(composeReply({ platform: null, links: [] }), null);
});

test('상품은 아티스트의 것, 이 계정의 것, 함께 쓰는 것 순서로 고르고, 다른 계정의 것은 쓰지 않는다', (t) => {
  const { db } = setup(t);
  const add = (name, more) => addLink(db, { name, url: `https://link.coupang.com/a/${encodeURIComponent(name)}`, ...more });
  add('함께 쓰는 것');
  add('1번 계정', { account: 1 });
  add('2번 계정', { account: 2 });
  add('아이브 것', { artist: 'IVE' });
  const names = (artist, account) => pickLinks(db, artist, account).links.map((l) => l.name);
  assert.deepEqual(names('IVE', 1), ['아이브 것', '1번 계정', '함께 쓰는 것']);
  assert.deepEqual(names('세븐틴', 2), ['2번 계정', '함께 쓰는 것']);
  assert.deepEqual(names(undefined, 3), ['함께 쓰는 것']);
});

test('고친 문구는 그대로 올리되, 댓글이 달리지 않으면 댓글을 가리키는 줄은 뺀다', () => {
  const topic = { kind: 'text' };
  const text = '첫 줄\n\n준비물 링크는 댓글에 있어요 (광고)\n끝 줄';
  assert.equal(writeMain({ topic, text }, { ads: true }), text);
  assert.equal(writeMain({ topic, text }, { ads: false }), '첫 줄\n\n끝 줄');
});

test('쿠팡에서 찾은 것 가운데 공식 상품만 넣는다', async (t) => {
  const { db, artists } = setup(t);
  const keys = { coupangAccessKey: 'ak', coupangSecretKey: 'sk' };
  const { base, requests } = await fakeApi(t, ({ url }) => {
    const keyword = new URL(url, 'http://x').searchParams.get('keyword');
    const names = /응원봉$/.test(keyword) ? ['아이브 호환 응원봉', '[공식] 아이브 응원봉 VER.2', '세븐틴 공식 응원봉']
      : /앨범$/.test(keyword) ? ['임영웅 정규 1집 IM HERO', '임영웅 포토카드 앨범 세트', '이찬원 앨범'] : [`${keyword} 세트`];
    return { body: { rCode: '0', data: { productData: names.map((productName, i) => ({ productName, productUrl: `https://link.coupang.com/re/${requests.length}-${i}` })) } } };
  });
  await fillFromCoupang(db, { artist: artists.get('IVE'), keys, now: NOW, base });
  const own = db.prepare("SELECT name FROM links WHERE artist = 'IVE'").all().map((r) => r.name);
  assert.deepEqual(own, ['[공식] 아이브 응원봉 VER.2']);
  const asked = requests.length;
  assert.equal(await fillFromCoupang(db, { artist: artists.get('IVE'), keys, now: NOW, base }), 2, '찾아본 아티스트는 두고 모자란 공용 상품만 더 찾는다');
  assert.ok(requests.slice(asked).every((r) => !decodeURIComponent(r.url).includes('아이브')));

  await fillFromCoupang(db, { artist: artists.get('임영웅'), keys, now: NOW, base });
  assert.deepEqual(db.prepare("SELECT name FROM links WHERE artist = '임영웅'").all().map((r) => r.name), ['임영웅 정규 1집 IM HERO']);
});

test('제목이 길고 여러 날 하는 공연도, 이름에 점이 든 공연도 글이 된다', () => {
  const show = {
    id: 'L', artist: 'Mr.Children', category: 'jpop', area: '서울특별시', start_date: '2027-01-13', end_date: '2027-01-17',
    title: '미스터 칠드런 데뷔 삼십오 주년 기념 아시아 투어 인 서울 앙코르: 우리가 함께 걸어온 모든 계절의 노래',
    venue: '서울 월드컵경기장 옆 H.Point 특설 야외무대 (구. 평화의 광장 임시 공연장) 제2구역 스탠딩',
    times: '수요일 ~ 금요일(19:30), 토요일(15:00,20:00), 일요일(14:00,18:00)',
    booking: [{ name: '놀유니버스' }, { name: 'ticket.example' }, { name: '멜론티켓' }],
  };
  for (const ads of [true, false]) {
    const { text } = composeMain({ kind: 'show', shows: [show] }, { today: '2027-01-08', ads });
    assert.ok(weight(text) <= X_LIMIT, `${weight(text)} ${text}`);
    assert.match(text, /1\.13\(수\)/);
    assert.match(text, /Mr\. Children/);
  }
});
