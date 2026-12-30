// 취소되거나 미뤄진 공연을 뉴스와 공지에서 알아내는 규칙. 여기에 나오는 가수와 공연, 기사 제목은 모두 지어낸 것이다.
import assert from 'node:assert/strict';
import test from 'node:test';
import { callOf, daysIn, judge, loadCancels, markOf, noteBack, noteCancel, noteGone, sortCancels, takeNews } from '../src/cancel.js';
import { listNews, parseArticle, parseFeed } from '../src/sources/news.js';
import { RemoteError } from '../src/http.js';
import { showOf, tempDb } from './helpers.js';

const NOW = new Date('2026-12-28T18:00:00+09:00');
const WRITTEN = '2026-12-28';

test('공연의 취소와 연기를 알리는 제목만 고른다', () => {
  const read = (titles) => titles.map((title) => callOf(title));
  assert.deepEqual(read([
    '별바다, 27일 서울 콘서트 취소…"진심으로 사과"', '8년 만의 별바다 내한 무산…주최 측 "전액 환불"', '별바다, 내한공연 2주 전인데…돌연 취소 공지', '기획공연 [별바다 리사이틀 -부산] 공연 취소 안내',
    '별바다 콘서트 취소…"다각도로 검토했지만 어려워"',
  ]), Array(5).fill('off'));
  assert.deepEqual(read(['별바다 전국투어 잠정 연기', '뮤지컬 ‘별밤’ 개막 연기…3월로', '별바다 콘서트, 내년 7월로 연기']), Array(3).fill('later'));
  assert.deepEqual(read([
    '시민단체, 별바다 공연 취소 촉구', '"공연 취소해달라" 부탁한 사연', '별바다 콘서트 취소 위기 넘겼다', '별바다 콘서트 취소표 노리는 법', '티켓 예매/취소 마감 시간 안내', // 아직 정하지 않았거나 표 이야기
    '별바다, 영화 시사회 취소하고 콘서트 준비', '콘서트 앞두고 숙박 예약 취소 급증', '해맞이 행사 줄줄이 취소', // 다른 것이 취소된 이야기
    '별바다, 연극 무대서 연기 호평', '콘서트에서 물오른 연기력 뽐낸 별바다', '뮤지컬 연기 도전한 별바다', // 배우의 연기
    '[별바다 콘서트] 티켓 오픈 일정 연기 안내', // 티켓을 여는 때만 바뀐 이야기
  ]), Array(12).fill(null));
  assert.deepEqual(['[공연취소] 별바다 콘서트', '별바다 콘서트 (잠정 연기)', '별바다 콘서트 [서울] 취소', '연극 <생활연기>', '배우수업: 연기 [대학로]', '별바다 콘서트'].map(markOf), ['off', 'later', 'off', null, null, null]);
});

test('기사에 적힌 날짜를 쓴 날에 맞춰 읽는다', () => {
  const cases = {
    '오는 30일 열릴 예정이던 공연': ['2026-12-30'], '오는 5일 서울 공연': ['2027-01-05'], '내년 1월 9일과 10일 부산에서': ['2027-01-09', '2027-01-10'], '1월 9~10일': ['2027-01-09', '2027-01-10'],
    '2027년 1월 9일(토), 1월 10일(일)': ['2027-01-09', '2027-01-10'], '2027.1.9(토) 19:00': ['2027-01-09'], '1/9(토) 공연': ['2027-01-09'], '다음 달 9일': ['2027-01-09'],
    '지난 17일 공식 SNS를 통해': [], '이틀 동안, 3일간, 3일 동안': [],
    '1월 9일 공연을 3월 6일로 미뤘다': ['2027-01-09'], // 새 날짜는 취소된 날이 아니다.
    '1월 9일 공연을 30일 취소했다': ['2027-01-09', '2026-12-30'],
  };
  for (const [text, days] of Object.entries(cases)) assert.deepEqual(daysIn(text, WRITTEN), days, text);
});

test('날짜나 장소까지 맞는 공연만 취소로 보고, 모르겠으면 묻는다', () => {
  const show = (city, start, end = start, venue = `${city} 문화회관`, area = city) => ({ id: city, title: `별바다 콘서트 [${city}]`, venue, area, first: start, last: end });
  const tour = [show('안산', '2027-01-09', '2027-01-10', '안산 문화회관', '경기도'), show('부산', '2027-01-02', '2027-01-03'), show('수원', '2027-01-16', '2027-01-17', '수원 문화회관', '경기도')];
  const look = (rows, title, lines = []) => { const { sure, ask } = judge(rows, { title, lines, written: WRITTEN }); return [sure, ask].map((list) => list.map(({ id }) => id)); };

  assert.deepEqual(look(tour, '별바다 콘서트 취소', ['오는 1월 9일과 10일 열릴 예정이던 공연이 취소됐다.']), [['안산'], []]);
  assert.deepEqual(look(tour, '별바다, 안산 공연 취소', ['별바다가 안산 문화회관에서 열 예정이던 1월 공연을 취소했다.']), [['안산'], []], '날짜가 없어도 장소가 맞으면 된다');
  assert.deepEqual(look(tour, '별바다 안산 공연 취소', ['1월 9일 공연이 취소됐다.']), [[], ['안산']], '이틀 가운데 하루만 적혀 있으면 묻는다');
  assert.deepEqual(look(tour, '별바다 콘서트 취소'), [[], ['안산', '부산', '수원']], '어느 도시인지 모르면 모두 멈추고 묻는다');
  assert.deepEqual(look(tour, '별바다 안산 공연 취소', ['안산 공연이 취소됐다. 1월 16일과 17일 수원 공연은 예정대로 진행된다. 환불은 1월 2일부터 3일까지 받는다.']), [[], ['안산']], '그대로 열리는 공연과 환불 날짜는 보지 않는다');
  assert.deepEqual(look(tour.slice(1), '별바다 안산 공연 취소', ['1월 9일과 10일 공연이 취소됐다.']), [[], []], '모르는 공연의 이야기로 다른 공연을 멈추지 않는다');
  assert.deepEqual(look(tour, '별바다, 마카오 팬미팅 돌연 취소'), [[], []], '해외 공연');
  assert.deepEqual(look([show('서울', '2027-01-08', '2027-03-01')], '별바다 서울 공연 취소', ['1월 8일부터 3월 1일까지 열릴 예정이던 공연이 취소됐다.']), [[], ['서울']], '오래 하는 공연은 하루만 취소됐을 수 있다');
});

const ARTIST = ['별바다', 'band', '["STARSEA"]'];
const addShow = (db, title, start, more = {}) => {
  const s = showOf('별바다', 'band', title, { start_date: start, ...more });
  db.prepare('INSERT INTO shows (id, title, start_date, end_date, venue, area, artist, category, listed_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)')
    .run(s.id, s.title, s.start_date, s.end_date, s.venue, s.area, s.artist, s.category, NOW.toISOString());
  return s;
};

test('우리가 다루는 공연의 기사만 열어 보고, 같은 기사는 다시 열지 않는다', async (t) => {
  const db = tempDb(t);
  db.prepare('INSERT INTO artists (name, category, aliases) VALUES (?, ?, ?)').run(...ARTIST);
  const show = addShow(db, 'STARSEA LIVE', '2027-01-09');
  const opened = [];
  const seen = new Set();
  const news = (title, url) => ({ title, url, written: WRITTEN, source: '어느신문 보도' });
  const take = (list) => takeNews(db, list, NOW, { seen, read: async ({ url }) => { opened.push(url); return ['오는 1월 9일 예정이던 공연이 취소됐다.']; } });

  assert.equal(await take([news('별바다 새 앨범 발매', 'a'), news('모르는가수 콘서트 취소', 'b'), news('별바다 콘서트 취소', 'c')]), 1);
  assert.deepEqual(opened, ['c']);
  assert.equal(await take([news('별바다 콘서트 취소', 'c'), news('별바다 콘서트 결국 취소', 'd')]), 0, '이미 확실한 소식이 있으면 그대로 둔다');
  assert.deepEqual(opened, ['c', 'd']);
  const [row, ...others] = loadCancels(db);
  assert.deepEqual([row.item, row.how, row.sure, row.source, row.url, row.days, others.length], [show.id, 'off', 1, '어느신문 보도', 'c', '2027-01-09~2027-01-09', 0]);
});

test('공연장이 낸 취소 공지는 그 공연장의 공연에만 맞춘다', async (t) => {
  const db = tempDb(t);
  db.prepare('INSERT INTO artists (name, category, aliases) VALUES (?, ?, ?)').run(...ARTIST);
  const here = addShow(db, '별바다 콘서트 [부산]', '2027-01-09', { venue: '부산콘서트홀 콘서트홀', area: '부산광역시' });
  addShow(db, '별바다 콘서트 [서울]', '2027-01-16', { venue: '예스24 라이브홀' });
  assert.equal(await takeNews(db, [{ title: '[별바다 콘서트] 공연 취소 안내', url: 'n1', written: WRITTEN, source: '부산콘서트홀 공지', venue: '부산콘서트홀' }], NOW), 1);
  assert.deepEqual(loadCancels(db).map(({ item, sure }) => [item, sure]), [[here.id, 1]]);
});

test('사람의 대답이 먼저고, 날짜가 바뀐 공연의 소식은 지난 것으로 본다', (t) => {
  const db = tempDb(t);
  const shows = [showOf('별바다', 'band', '별바다 콘서트', { start_date: '2027-01-09' }), showOf('달바다', 'band', '달바다 콘서트', { start_date: '2027-01-10' })];
  const [first, second] = shows;
  const openings = [
    { id: 't1', artist: '별바다', title: '별바다 콘서트', show_when: '1.9(토)', venue: null }, { id: 't2', artist: '별바다', title: '별바다 콘서트', show_when: '3.6(토)', venue: null },
  ];
  const note = (show, sure, at, url = 'u') => noteCancel(db, { id: show.id, days: `${show.start_date}~${show.end_date}` }, { how: 'off', sure, source: '어느신문 보도', url }, new Date(at));
  const sort = (answers = [], rows = shows) => { const { off, ask } = sortCancels({ shows: rows, openings, cancels: loadCancels(db), answers }); return [[...off.keys()], [...ask.keys()]]; };
  const said = (show, answer, at = '2026-12-28T10:00:00.000Z') => [{ key: `gone:${show.id}`, answer, at, about: { days: `${show.start_date}~${show.end_date}` } }];

  note(first, true, '2026-12-28T09:00:00Z');
  note(second, false, '2026-12-28T09:00:00Z');
  assert.deepEqual(sort(), [[first.id, 't1'], [second.id]], '취소된 공연의 티켓 소식도 멈춘다');
  assert.deepEqual(sort(said(second, 'off')), [[first.id, second.id, 't1'], []]);
  assert.deepEqual(sort(said(first, 'on')), [[], [second.id]], '사람이 그대로 열린다고 했다');
  assert.deepEqual(sort([], [{ ...first, start_date: '2027-02-06', end_date: '2027-02-06' }]), [[], []], '새 날짜로 바뀌었다');
  note(second, true, '2026-12-28T11:00:00Z', 'v');
  assert.deepEqual(sort(said(second, 'on')), [[first.id, 't1'], [second.id]], '그대로 열린다고 한 뒤에 확실한 소식이 새로 오면 다시 묻는다');
});

test('RSS와 뉴스 사이트맵을 함께 읽고, 기사에서는 본문만 남긴다', async () => {
  const rss = '<rss><channel><title>신문</title><item><title><![CDATA[별바다 &quot;취소&quot;]]></title><link>https://n.test/1</link><description><![CDATA[<p>첫 줄<br />둘째 줄</p>]]></description><pubDate>Mon, 28 Dec 2026 23:30:00 +0900</pubDate></item></channel></rss>';
  const map = '<urlset><url><loc>https://n.test/2</loc><news:news><news:publication_date>2026-12-28T00:10:00+09:00</news:publication_date><news:title>별바다 콘서트</news:title></news:news></url><url><loc>https://n.test/3</loc></url></urlset>';
  assert.deepEqual(parseFeed(rss), [{ title: '별바다 "취소"', url: 'https://n.test/1', written: '2026-12-28', lines: ['첫 줄', '둘째 줄'] }]);
  assert.deepEqual(parseFeed(map), [{ title: '별바다 콘서트', url: 'https://n.test/2', written: '2026-12-28' }]);
  assert.deepEqual(parseArticle('<h1>제목</h1><div itemprop="articleBody"><p>본문 하나.</p><a href="/x">다른 기사 1월 3일</a><p>본문 둘.</p><p>무단전재 및 재배포 금지</p><p>관련 기사</p></div>'), ['본문 하나.', '본문 둘.']);
  assert.deepEqual(parseArticle('<p>모르는 화면</p>'), []);

  const feeds = [{ name: '하나', urls: ['1'] }, { name: '둘', urls: ['2'] }];
  const get = async (url) => { if (url === '1') throw new RemoteError('안 열려요'); return map; };
  const { rows, missed } = await listNews({ feeds, get, rest: 0 });
  assert.deepEqual([rows.map((r) => r.source), missed], [['둘 보도'], ['하나']]);
  await assert.rejects(listNews({ feeds: feeds.slice(0, 1), get, rest: 0 }), { message: '안 열려요' });
});

test('제목에 취소라고 적힌 공연은 적어 두지 않아도 멈추고, 그대로 열린다고 하면 푼다', () => {
  const shows = [showOf('별바다', 'band', '[공연취소] 별바다 콘서트', { start_date: '2027-01-09' })];
  const openings = [{ id: 'y', site: 'YES24', artist: '달바다', title: '달바다 콘서트 (취소)', show_when: '1.10(일)', venue: null, url: 'u' }];
  const sort = (answers) => [...sortCancels({ shows, openings, cancels: [], answers }).off.values()].map(({ item, how, source }) => [item, how, source]);
  assert.deepEqual(sort([]), [[shows[0].id, 'off', 'KOPIS'], ['y', 'off', 'YES24 공지']]);
  assert.deepEqual(sort([{ key: `gone:${shows[0].id}`, answer: 'on', at: '2026-12-28T10:00:00.000Z', about: { days: '2027-01-09~2027-01-09' } }]), [['y', 'off', 'YES24 공지']]);
});

test('소식이 나온 뒤에 KOPIS에 오른 공연은 새로 잡힌 공연이라 그 소식에 맞추지 않는다', async (t) => {
  const db = tempDb(t);
  const show = addShow(db, '별바다 콘서트', '2027-01-09');
  const notice = { title: '[별바다 콘서트] 공연 취소 안내', url: 'https://hall.test/7', written: '2026-12-09', source: '어느공연장 공지', venue: show.venue };
  const taken = async (registered) => {
    db.prepare('UPDATE shows SET registered = ? WHERE id = ?').run(registered, show.id);
    db.exec('DELETE FROM cancels');
    return takeNews(db, [notice], NOW);
  };
  assert.deepEqual([await taken('2026-11-20 10:00'), await taken('2026-12-09 10:00'), await taken('2026-12-20 10:00'), await taken(null)], [1, 1, 0, 1]);
});

test('KOPIS에서 사라진 공연은 시간을 두고 두 번 없을 때 내려간 것으로 보고, 뉴스가 있었으면 바로 확인된 것으로 본다', (t) => {
  const db = tempDb(t);
  const [first, second] = [addShow(db, '별바다 콘서트', '2027-01-09'), addShow(db, '별바다 콘서트 [부산]', '2027-01-16')];
  const later = (minutes) => new Date(NOW.getTime() + minutes * 60000);
  const notes = () => Object.fromEntries(loadCancels(db).map(({ item, how, sure }) => [item, `${how} ${sure}`]));
  noteGone(db, first, NOW);
  noteGone(db, first, later(10));
  assert.deepEqual(notes(), { [first.id]: 'gone 0' }, '잇따라 물은 것은 한 번으로 친다');
  noteGone(db, first, later(180));
  assert.deepEqual(notes(), { [first.id]: 'gone 1' });
  noteBack(db, first.id);
  noteCancel(db, { id: second.id, days: '2027-01-16~2027-01-16' }, { how: 'later', sure: false, source: '어느신문 보도', url: 'u' }, NOW);
  noteGone(db, second, later(180));
  assert.deepEqual(notes(), { [second.id]: 'later 1' });
});
