import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { classify, loadArtists, makeArtist, matchArtist, parseArtistFile } from '../src/artists.js';
import { collect, loadSamples } from '../src/collect.js';
import { getSettings, saveSettings } from '../src/db.js';
import { RemoteError } from '../src/http.js';
import { GENRES } from '../src/genres.js';
import { getShow, parseDetailRow, parseListRow, parseRankRow, parseRows, venueName } from '../src/sources/kopis.js';
import { parseShowDates, parseWhen, readOpenTimes, linesOf } from '../src/sources/notice.js';
import { SITES } from '../src/sources/sites.js';
import { busanShowDay, pageData, parseBalconyDetail, parseBalconyList, parseArkoList, parseBusanList, parseLgList, parseSacDetail, parseSacList, parseSeenseeDetail, parseSeenseeList, parseSejongDetail, parseSejongList, parseSjacDetail, parseSjacList } from '../src/sources/venues.js';
import { parseDetail, parseList } from '../src/sources/yes24.js';
import { fromKst, weekday } from '../src/time.js';
import { tempDb } from './helpers.js';

const fixture = (name) => readFileSync(new URL(`./fixtures/${name}`, import.meta.url), 'utf8');

test('KOPIS 목록과 상세를 읽는다', () => {
  const list = parseRows(fixture('kopis-list.xml')).map(parseListRow);
  assert.equal(list.length, 2);
  assert.equal(list[0].start, '2027-01-29');
  assert.equal(list[1].title, '동네 밴드 & 친구들 <정기공연>');
  assert.equal(list[1].venue, '작은 소극장');

  const [show] = parseRows(fixture('kopis-detail.xml')).map(parseDetailRow);
  assert.equal(show.venue, '올림픽공원 KSPO DOME (체조경기장)');
  assert.equal(show.times, '금요일(19:30), 토요일(18:00), 일요일(16:00)');
  assert.deepEqual(show.booking.map((b) => b.name), ['멜론티켓']);
  assert.equal(show.visit, false);
  assert.equal(parseDetailRow('<visit>Y</visit><festival>Y</festival>').festival, true);
  assert.equal(parseDetailRow('<frstregdt>2026-12-28 16:39:15</frstregdt>').registered, '2026-12-28 16:39');
  const ranks = '<?xml version="1.0"?><boxofs><boxof><prfnm>캣츠 [부산]</prfnm><prfpd>2027.02.13~2027.02.14</prfpd><area>부산</area><rnum>14</rnum><mt20id>PF1</mt20id></boxof></boxofs>';
  assert.deepEqual(parseRows(ranks).map(parseRankRow), [{ id: 'PF1', rank: 14, title: '캣츠 [부산]', area: '부산', start: '2027-02-13', end: '2027-02-14' }]);
});

test('KOPIS 오류를 알아본다', () => {
  const error = (code) => `<?xml version="1.0"?><dbs><db><returncode>${code}</returncode><errmsg>X</errmsg></db></dbs>`;
  assert.throws(() => parseRows(error('02')), { retry: false, message: /등록되지 않은 키/ });
  assert.throws(() => parseRows(error('03')), { retry: true, message: /잠깐 문제가/ });
  assert.deepEqual(parseRows(error('04')), []);
  assert.deepEqual(parseRows('<?xml version="1.0"?><dbs/>'), []);
  assert.throws(() => parseRows('<html>점검 중</html>'), /알아볼 수 없는/);
});

test('KOPIS가 요청을 잠깐 막으면 기다렸다가 다시 묻고, 계속 막으면 그만둔다', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const blocked = () => new Response('<HTML><TITLE>400 Bad Request</TITLE><BODY><H1>Request Blocked</H1></BODY></HTML>', { status: 400 });
  const answers = [blocked, blocked, () => new Response(fixture('kopis-detail.xml'))];
  const { mock: asked } = t.mock.method(globalThis, 'fetch', async () => (answers.shift() ?? blocked)());
  /** 기다리는 시간을 1초씩 흘려보내며 답을 받는다. */
  const through = async (work) => {
    let waited = 0;
    let done = false;
    work.catch(() => {}).finally(() => { done = true; });
    for (; !done && waited < 200; waited += 1) {
      await new Promise((resolve) => setImmediate(resolve));
      t.mock.timers.tick(1000);
    }
    return waited;
  };
  const show = getShow('k', 'PF1');
  assert.ok(await through(show) <= 30);
  assert.equal((await show).venue, '올림픽공원 KSPO DOME (체조경기장)');
  assert.equal(asked.callCount(), 3);

  const never = getShow('k', 'PF1');
  assert.ok(await through(never) <= 90, '막혀 있어도 2분 안에 그만둔다');
  await assert.rejects(never, { name: 'RemoteError', retry: true, message: /막고 있어요/, detail: '400 Bad Request Request Blocked' });
  assert.equal(asked.callCount(), 3 + 4);
});

test('공연장 이름에서 옛 이름과 되풀이를 뺀다', () => {
  assert.equal(venueName('해바라기소극장 (구. 훈아트홀) (해바라기소극장 (구. 훈아트홀) )'), '해바라기소극장');
  assert.equal(venueName('킨텍스 (제1전시장)'), '킨텍스 제1전시장');
  assert.equal(venueName('고척스카이돔 (고척스카이돔)'), '고척스카이돔');
});

test('YES24 티켓오픈 공지를 읽는다', () => {
  const rows = parseList(fixture('yes24-list.html'));
  const dkb = rows.find((r) => r.id === 'yes24-19023');
  assert.equal(dkb.title, '2027 DKB FAN MEET-UP [BB 새.복.많]');
  assert.equal(dkb.openAt, '2026-12-28 18:00');
  assert.equal(dkb.presaleName, '팬클럽 선예매');
  assert.equal(dkb.presaleAt, '2026-12-23 18:00');
  assert.ok(rows.some((r) => r.title.startsWith('뮤지컬 <두 도시 이야기>')));
  assert.equal(parseWhen('2026.12.28(월) 오후 12:30'), '2026-12-28 12:30');
  assert.equal(parseWhen('추후공지'), null);
});

test('YES24 공지는 적는 방식이 달라도 공연 날짜와 장소를 읽는다', () => {
  assert.deepEqual(parseDetail(fixture('yes24-detail.html')), { title: '2027 DKB FAN MEET-UP [BB 새.복.많]', showWhen: '1.17(일)', venue: '슈피겐홀' });
  assert.deepEqual(parseDetail(fixture('yes24-detail-b.html')), { title: '2027 MIYEON FAN-CON [this is MY scene]', showWhen: '1.31(일)', venue: '예스24 라이브홀' });
  assert.deepEqual(parseDetail(fixture('yes24-detail-c.html')), {
    title: 'YESUNG 10TH ANNIVERSARY TOUR ENCORE - ABOUT THE ORDINARY : I KEPT MY WORD, COULD YOU KEEP MY WORLD? IN SEOUL', showWhen: '3.6(토)–7(일)', venue: '예스24 라이브홀',
  });
  assert.deepEqual(parseShowDates('2027년 1월 30일(토) ~ 31일(일)'), { start: '2027-01-30', end: '2027-01-31' });
  assert.deepEqual(parseShowDates('2027.1.30(토) ~ 2.1(월)'), { start: '2027-01-30', end: '2027-02-01' });
  assert.equal(parseShowDates('2027.1.30 ~ 미정'), null);
  assert.equal(parseShowDates('추후 공지'), null);
});

test('아티스트를 헷갈리지 않는다', (t) => {
  const artists = loadArtists(tempDb(t));
  const name = (title) => matchArtist(title, artists)?.name ?? null;
  assert.equal(name('LIVE WORLD TOUR'), null);
  assert.equal(name('THE KEYBOARD CONCERT'), null);
  assert.equal(name('EXO-KASE Fancon Tour'), 'EXO-KASE');
  assert.equal(name('캣츠아이 첫 단독 내한공연'), 'KATSEYE');
  assert.equal(name('LiSA LIVE'), 'LiSA');
  assert.equal(name('캔들라이트: 방탄소년단 베스트'), null);
  assert.equal(name('[취소] 아이유 콘서트'), '아이유', '취소된 공연도 누구의 것인지는 안다');
  assert.equal(matchArtist('새팀 콘서트', [makeArtist('새팀', 'idol')]).name, '새팀');
  // KOPIS에 실제로 올라온 제목들
  assert.equal(name('웬디 완더 내한공연 (THE HOUSE OF Wendy Wander ASIA TOUR) [서울]'), '웬디 완더');
  assert.equal(name('터치드 (TOUCHED) 단독 콘서트: HIGHLIGHT Ⅴ'), '터치드');
  assert.equal(name('HIGHLIGHT LIVE 2027: THE BLUE'), 'HIGHLIGHT');
  assert.equal(name('CITY OF ONF : DAY and NIGHT'), 'ONF');
  assert.equal(name('Awesome Stage: SF9'), 'SF9');
  assert.equal(name('제천예술의전당 Winter Live: 넉살 X 딥플로우 X DJ바비앙 [제천]'), '넉살');
  assert.equal(name('AoiEir LIVE TOUR: UNBOUND [서울]'), '아오이 에이루');
  assert.equal(name('YOKO TAKAHASHI EVANGELION Live Tour: Nocturne'), '타카하시 요코');
  assert.equal(name('이은미 콘서트 with 오케스트라: 추억이 핀다 [고양]'), '이은미');
  assert.equal(name('임창정 콘서트: 트롯플래닛'), '임창정 트롯플래닛');
  assert.equal(name('김대윤 트리오: A Tribute to Gershwin'), '김대윤 트리오');
  // 흔한 낱말과 같은 이름은 제목 맨 앞에 나올 때만 찾는다.
  assert.equal(name('부활 연말 콘서트: Where Is Here'), '부활');
  assert.equal(name('SERIES.L, 적재: Resonance'), '적재');
  assert.equal(name('청춘의 부활 콘서트'), null);
  assert.equal(name('설 콘서트'), null);
  assert.equal(name('김광석 트리뷰트: 이은미'), null);
});

test('아티스트 목록의 장르는 모두 있는 장르이고, 한 이름은 한 번만 나온다', () => {
  const list = parseArtistFile(readFileSync(new URL('../src/data/artists.txt', import.meta.url), 'utf8'));
  assert.deepEqual([...new Set(list.map((a) => a.category))].filter((c) => !(c in GENRES)), []);
  const names = list.map((a) => a.name);
  assert.deepEqual(names.filter((n, i) => names.indexOf(n) !== i), []);
});

test('모르는 이름의 공연은 제목과 KOPIS 표시로 장르를 가린다', (t) => {
  const artists = loadArtists(tempDb(t));
  const genre = (title, marks) => { const found = classify({ title, ...marks }, artists); return found && [found.category, found.name]; };
  const cases = [
    // KOPIS와 YES24에 실제로 올라온 제목들
    ['뮤지컬 <캣츠> 내한공연-부산', 'musical', '캣츠'],
    ['프랑스 뮤지컬 [로미오와 줄리엣] 마지막', 'musical', '로미오와 줄리엣'],
    ['식스 더 뮤지컬(SIX THE MUSICAL) 4차', 'musical', '식스 더 뮤지컬'],
    ['연극 〈오픈 더 도어〉 4차', 'play', '오픈 더 도어'],
    ['광주힙합페스티벌', 'hiphop', '광주힙합페스티벌'],
    ['패밀리 재즈 콘서트: 재즈로 듣는 지브리 & 디즈니 OST [대구]', 'jazz', '패밀리 재즈'],
    ['색깔 있는 재즈 일곱번째, 재즈 관악기 페스티벌 [인천 남동]', 'jazz', '색깔 있는 재즈'],
    ['통영국제음악제, 재즈콘서트', 'jazz', '통영국제음악제'],
    ['[전남광주통합특별시립교향악단] 414회 정기연주회 ‘신년음악회：Variety’', 'classic', '전남광주통합특별시립교향악단'],
    ['2027 프랑스 국립 오케스트라 내한 공연 with 베르트랑 샤마유', 'classic', '프랑스 국립 오케스트라'],
    ['777 Festival vol.7', 'festival', '777 Festival'],
    // 만들어 본 제목들
    ['연극 라이어 - 서울', 'play', '라이어'],
    ['[부산] 뮤지컬 <아주 긴 제목의 이야기가 이어지는..', 'musical', '아주 긴 제목의 이야기가 이어지는'],
    ['7080 추억의 콘서트', 'retro', '7080 추억의 콘서트'],
    ['낯선 밴드 첫 단독 내한공연: FIRST TIME', 'world', '낯선 밴드'],
    ['낯선 밴드 [첫 내한]', 'world', '낯선 밴드'],
    ['[취소] 광주힙합페스티벌', 'hiphop', '광주힙합페스티벌'], // 글에 쓰지 않는 것은 cancel.js가 정한다.
  ];
  for (const [title, category, name] of cases) assert.deepEqual(genre(title), [category, name], title);

  assert.deepEqual(genre('INDEX', { visit: 1, festival: 1 }), ['festival', 'INDEX']);
  assert.deepEqual(genre('TETRAPOD: Intermingle', { visit: 1 }), ['world', 'TETRAPOD']);
  for (const title of ['TETRAPOD: Intermingle', '송년음악회: 아듀 2026 [영천]', '뮤지컬 배우 홍길동 콘서트', '홍길동 콘서트 with 오케스트라', '홍길동 팬 페스타', '어린이 재즈 콘서트']) {
    assert.equal(genre(title), null, title);
  }
});

test('뮤지컬, 연극, 클래식은 KOPIS가 나눠 둔 장르를 믿고 이름만 제목에서 찾는다', (t) => {
  const artists = loadArtists(tempDb(t));
  const genre = (title, field) => { const found = classify({ title, field }, artists); return found && [found.category, found.name]; };
  const cases = [
    // KOPIS에 실제로 올라온 제목들
    ['캣츠 내한공연 (Musical CATS) [성남]', 'musical', 'musical', '캣츠'],
    ['소현, 새벽을 연 자', 'musical', 'musical', '소현, 새벽을 연 자'],
    ['제4회 대구창작뮤지컬페스타, 시간을 돌아 너에게 [대구]', 'musical', 'musical', '시간을 돌아 너에게'],
    ['제천예술의전당 Winter Live, 이상한 나라의 앨리스: 완다랜드', 'musical', 'musical', '이상한 나라의 앨리스: 완다랜드'],
    ['남도일보 창사 30주년 기념 공연, 사랑해 엄마 [광주]', 'play', 'play', '사랑해 엄마'],
    ['생활연기 [대학로]', 'play', 'play', '생활연기'],
    ['지브리 & 디즈니 영화음악 FESTA [서울] (01.02)', 'classic', 'classic', '지브리 & 디즈니 영화음악 FESTA'],
    ['제637회 부산시립교향악단 정기연주회 [부산]', 'classic', 'classic', '부산시립교향악단'],
    ['명연주시리즈: 손열음 & 프랑크푸르트 방송교향악단 [대구]', 'classic', 'classic', '손열음'],
    ['몬스터 헌터 오케스트라 콘서트: ~수렵 음악제~ in KOREA', 'classic', 'subculture', '몬스터 헌터'],
    ['박지현 귀국 바이올린 독주회', 'classic', 'classic', '박지현 귀국 바이올린 독주회'], // 트로트 가수 박지현이 아니다.
    ['지브리 & 디즈니 오케스트라 콘서트 with 유진박 [서울]', 'classic', 'classic', '지브리 & 디즈니 오케스트라'],
  ];
  for (const [title, field, category, name] of cases) assert.deepEqual(genre(title, field), [category, name], title);
  assert.equal(genre('빈 필하모닉 신년음악회 라이브 [고양] (영상화)', 'classic'), null);
  assert.equal(genre('[패키지] 성남시립교향악단 정기연주회 시즌권', 'classic'), null);
  assert.deepEqual(genre('[공연취소] 캣츠', 'musical'), ['musical', '캣츠']);
});

/** 티켓 오픈 공지를 받는 곳이 하나일 때 */
const oneSite = (read) => ({ yes24: { name: 'YES24', whole: true, read: { pause: 0, ...read } } });
const noNotices = oneSite({ listOpenings: async () => [] });

/** 대중음악 목록만 돌려주는 KOPIS. 고친 공연을 물으면 없다고 한다. */
const musicOnly = (rows) => async (key, field, today, days, { after } = {}) => (field === 'music' && !after ? rows : []);

test('수집하면 사라진 공연은 지우고, 한쪽이 실패해도 나머지는 계속한다', async (t) => {
  const db = tempDb(t);
  const now = new Date('2026-12-28T03:00:00Z');
  const row = (id, title) => ({ id, title, start: '2027-01-10', end: '2027-01-10', venue: '고척스카이돔', area: '서울특별시', openRun: false });
  const kopis = {
    pause: 0,
    listRanks: async () => [],
    listShows: musicOnly([row('A', 'IVE 콘서트'), row('B', '세븐틴 콘서트'), { ...row('C', 'TWICE 콘서트 [일본 도쿄]'), area: '' }]),
    getShow: async (key, id) => ({ ...row(id, '상세 제목'), times: '일요일(17:00)', booking: [] }),
  };
  const sites = oneSite({ listOpenings: async () => { throw new Error('점검 중'); } });
  await collect({ db, secrets: { kopisKey: 'k' }, now, kopis, sites });
  assert.equal(getSettings(db).collect.kopis.matched, 2, '해외 공연은 뺀다');
  assert.equal(getSettings(db).collect.yes24.ok, false);

  kopis.listShows = musicOnly([row('A', 'IVE 콘서트')]);
  await collect({ db, secrets: { kopisKey: 'k' }, now: new Date(now.getTime() + 60000), kopis, sites });
  assert.deepEqual(db.prepare('SELECT id FROM shows').all().map((r) => r.id), ['A']);

  // 빈 목록은 믿지 않고, 모아 둔 일정과 마지막으로 받은 때를 그대로 둔다.
  const { at } = getSettings(db).collect.kopis;
  kopis.listShows = async () => [];
  await collect({ db, secrets: { kopisKey: 'k' }, now: new Date(now.getTime() + 120000), kopis, sites });
  assert.equal(db.prepare('SELECT COUNT(*) n FROM shows').get().n, 1);
  assert.equal(getSettings(db).collect.kopis.ok, false);
  assert.equal(getSettings(db).collect.kopis.at, at);
  assert.equal(getSettings(db).collect.yes24.ok, false);
});

test('뮤지컬, 연극, 클래식은 새로 시작하는 공연만 순위와 함께 받고, 한 분야가 안 받아지면 전에 받은 것을 쓴다', async (t) => {
  const db = tempDb(t);
  const now = new Date('2026-12-28T03:00:00Z');
  const row = (id, title, start = '2027-01-16', end = '2027-03-14') => ({ id, title, start, end, venue: '예술의전당', area: '서울특별시', openRun: false });
  const lists = {
    music: [row('A', 'IVE 콘서트', '2027-01-10', '2027-01-10')],
    musical: [row('M1', '모차르트!'), row('M2', '작은 뮤지컬'), row('M3', '백설공주 [부산]'), row('M4', '시카고 [서울]', '2026-11-01'), { ...row('M5', '점프'), openRun: true }, { ...row('M6', '구름빵'), venue: '레미어린이극장' }],
    play: [row('P1', '리턴 투 햄릿')],
    classic: [row('C1', '양인모의 베토벤', '2027-02-01', '2027-02-01'), row('C2', '귀국 피아노 독주회', '2027-02-01', '2027-02-01')],
  };
  const asked = [];
  const kopis = {
    pause: 0,
    listShows: async (key, field, today, days, { kids } = {}) => (kids ? lists[field].filter((r) => r.id === 'M3') : lists[field]),
    listRanks: async (key, field) => (field === 'musical' ? [{ id: 'M4', rank: 2, title: '시카고 [서울]' }, { id: 'M1', rank: 11, title: '모차르트!' }] : []),
    getShow: async (key, id) => { asked.push(id); return { ...Object.values(lists).flat().find((r) => r.id === id), times: '', booking: [] }; },
  };
  const run = (minutes) => collect({ db, secrets: { kopisKey: 'k' }, now: new Date(now.getTime() + minutes * 60000), kopis, sites: noNotices });
  const saved = () => db.prepare('SELECT id, category, rank FROM shows ORDER BY id').all().map((r) => [r.id, r.category, r.rank]);
  const all = [['A', 'idol', null], ['C1', 'classic', null], ['C2', 'classic', null], ['M1', 'musical', 11], ['M2', 'musical', null], ['P1', 'play', null]];
  const first = (await run(0)).kopis;
  assert.deepEqual(saved(), all, '어린이 공연, 이미 시작한 공연, 끝나는 날이 없는 공연은 뺀다');
  assert.deepEqual([first.count, first.matched, first.note], [6, 6, undefined]);
  assert.deepEqual(getSettings(db).ranks.musical.rows.map((r) => r.title), ['시카고 [서울]', '모차르트!'], '순위 글에는 이미 시작한 공연도 싣는다');
  assert.deepEqual(asked, ['A', 'M1', 'C1'], '혼자서도 글이 될 공연만 자세한 정보를 받는다');

  lists.music = [row('B', '세븐틴 콘서트')];
  lists.musical = [row('M1', '모차르트!')];
  lists.play = [];
  const second = (await run(1)).kopis;
  assert.equal(second.ok, true);
  assert.match(second.note, /^연극 일정은 이번에 받지 못해서/);
  assert.deepEqual(saved().map(([id]) => id), ['B', 'C1', 'C2', 'M1', 'P1']);
});

test('예시 공연은 언제 열어도 앞으로 열리는 공연이고 요일은 그대로이며, 진짜 일정이 있으면 넣지 않는다', async (t) => {
  const db = tempDb(t);
  const read = () => db.prepare('SELECT * FROM shows ORDER BY id').all();
  loadSamples(db, new Date('2026-12-28T03:00:00Z'));
  const before = read();
  await collect({ db, secrets: {}, now: new Date('2027-09-15T03:00:00Z'), sites: {} });
  const after = read();
  assert.deepEqual([after.length, after.filter((s) => s.start_date > '2027-09-15').length], [40, 40]);
  const shape = (s) => [s.id, weekday(s.start_date), weekday(s.end_date), Date.parse(s.end_date) - Date.parse(s.start_date)];
  assert.deepEqual(after.map(shape), before.map(shape));

  db.exec("DELETE FROM shows WHERE id <> (SELECT MIN(id) FROM shows); UPDATE shows SET sample = 0");
  await collect({ db, secrets: {}, now: new Date('2027-09-15T03:00:00Z'), sites: {} });
  assert.equal(read().length, 1);
});

test('KOPIS가 요청을 막고 있으면 받은 것까지만 저장하고, 나머지는 묻지 않는다', async (t) => {
  const db = tempDb(t);
  const now = new Date('2026-12-28T03:00:00Z');
  const row = (id, title) => ({ id, title, start: '2027-01-10', end: '2027-01-10', venue: '고척스카이돔', area: '서울특별시', openRun: false });
  const asked = [];
  const blocked = (what) => { asked.push(what); throw new RemoteError('KOPIS가 요청을 막고 있어요.', { retry: true, code: 'blocked' }); };
  const kopis = {
    pause: 0, listRanks: async () => [], getShow: async (key, id) => blocked(id),
    listShows: async (key, field) => (field === 'music' ? [row('A', 'IVE 콘서트'), row('B', '세븐틴 콘서트')] : field === 'musical' ? blocked(field) : []),
  };
  const run = () => collect({ db, secrets: { kopisKey: 'k' }, now, kopis, sites: {} });
  await run();
  assert.deepEqual(asked, ['musical']);
  assert.equal(db.prepare('SELECT COUNT(*) n FROM shows').get().n, 2);
  assert.deepEqual([getSettings(db).collect.kopis.ok, getSettings(db).collect.kopis.error], [false, 'KOPIS가 요청을 막고 있어요.']);

  const { listShows } = kopis;
  kopis.listShows = async (key, field, ...more) => (field === 'music' ? listShows(key, field, ...more) : [row(field, '장화홍련 [서울]')]);
  await run();
  assert.equal(asked.length, 2, '자세한 정보도 하나에서 막히면 멈춘다');
});

test('자세한 정보가 한두 번 안 받아져도 이어서 받고, 잇따라 안 되면 멈추고 알린다', async (t) => {
  const db = tempDb(t);
  const now = new Date('2026-12-28T03:00:00Z');
  const rows = ['01', '02', '03', '04', '05', '06'].map((n) => ({ id: n, title: `IVE 콘서트 ${n}`, start: `2027-01-${n}`, end: `2027-01-${n}`, venue: 'KSPO', area: '서울특별시', openRun: false }));
  let bad = ['02', '04', '05'];
  const kopis = {
    pause: 0,
    listRanks: async () => [],
    listShows: musicOnly(rows),
    getShow: async (key, id) => {
      if (bad.includes(id)) throw new RemoteError('KOPIS에 응답이 없어요.', { retry: true });
      return { ...rows.find((r) => r.id === id), times: '', booking: [], visit: false, festival: false };
    },
  };
  const run = () => collect({ db, secrets: { kopisKey: 'k' }, now, kopis, sites: noNotices });
  const missing = () => db.prepare('SELECT id FROM shows WHERE checked_at IS NULL ORDER BY id').all().map((r) => r.id);
  assert.equal((await run()).kopis.ok, true);
  assert.deepEqual(missing(), ['02', '04', '05']);

  bad = ['02', '04', '05'];
  const { kopis: status } = await run();
  assert.equal(status.ok, false);
  assert.match(status.error, /응답이 없어요/);
  assert.equal(db.prepare('SELECT COUNT(*) n FROM shows').get().n, 6, '이미 받은 목록은 지우지 않는다');

  bad = [];
  assert.equal((await run()).kopis.ok, true);
  assert.deepEqual(missing(), []);
});

test('모르는 공연은 자세한 정보를 한 번만 받아서 내한, 축제 표시로 장르를 가린다', async (t) => {
  const db = tempDb(t);
  const now = new Date('2026-12-28T03:00:00Z');
  const row = (id, title) => ({ id, title, start: '2027-01-20', end: '2027-01-20', venue: '클럽', area: '서울특별시', openRun: false });
  const rows = [row('A', 'TETRAPOD: Intermingle'), row('B', '알 수 없는 밤'), row('C', 'IVE 콘서트')];
  const asked = [];
  const kopis = {
    pause: 0,
    listRanks: async () => [],
    listShows: musicOnly(rows),
    getShow: async (key, id) => { asked.push(id); return { ...rows.find((r) => r.id === id), times: '', booking: [], visit: id === 'A', festival: false }; },
  };
  const run = (hours) => collect({ db, secrets: { kopisKey: 'k' }, now: new Date(now.getTime() + hours * 3600000), kopis, sites: noNotices });
  const genres = () => db.prepare('SELECT id, category, artist FROM shows ORDER BY id').all().map((r) => [r.id, r.category, r.artist]);
  await run(0);
  const expected = [['A', 'world', 'TETRAPOD'], ['B', null, null], ['C', 'idol', 'IVE']];
  assert.deepEqual(genres(), expected);
  assert.deepEqual(asked, ['C', 'A', 'B'], '아는 아티스트를 먼저 받는다');
  assert.equal(getSettings(db).collect.kopis.matched, 2);

  await run(80);
  assert.deepEqual(genres(), expected, '목록을 새로 받아도 표시를 잊지 않는다');
  assert.deepEqual(asked.slice(3).sort(), ['A', 'C'], '모르는 공연은 다시 받지 않는다');
});

test('공지마다 다르게 적힌 날짜와 시각을 읽는다', () => {
  const near = '2026-12-20';
  const cases = [
    ['2026년 12월 30일(수) 14:00', '2026-12-30 14:00'],
    ['26.12.2.(수) 14시 오픈', '2026-12-02 14:00'],
    ['12.10.( 목 ) 19:30', '2026-12-10 19:30'],
    ['01월 13일(수) 오후 2시', '2027-01-13 14:00'],
    ['12월 18일(금) 오전 11시 30분', '2026-12-18 11:30'],
    ['1/5(화) 2시 반', '2027-01-05 14:30'],
    ['2026.12.31(목) 오전 12:00', '2026-12-31 00:00'],
    ['11월 18일 (수) 11AM - 4PM', '2026-11-18 11:00'],
    ['1월 20일 (수) 2PM', '2027-01-20 14:00'],
    ['12.30(수) 12:30 PM', '2026-12-30 12:30'],
  ];
  for (const [text, when] of cases) assert.equal(parseWhen(text, near), when, text);
  assert.equal(parseWhen('12.10.(목) 19:30'), null, '해를 짐작할 근거가 없으면 읽지 않는다');
  assert.equal(parseWhen('99,000원 / 77,000원', near), null);
});

test('먼저 사는 회원이 있으면 선예매로 나누고, 공연 시각은 티켓이 열리는 시각으로 읽지 않는다', () => {
  const read = (text) => { const { openAt, presaleName, presaleAt } = readOpenTimes(text.split('\n'), '2026-12-15'); return [openAt, presaleName, presaleAt]; };
  // 아르코, LG아트센터, 부산콘서트홀, 신시컴퍼니에 실제로 올라온 공지의 모양
  assert.deepEqual(read('<예매오픈>\nㅇ ARKO 매니아회원 선예매 오픈 12.22(화) 14:00\nㅇ ARKO 일반 예매 오픈 12.23(수) 14:00\n<공연정보>\nㅇ 공연일자 : 2027.01.23(토) 19:00'), ['2026-12-23 14:00', 'ARKO 매니아회원 선예매', '2026-12-22 14:00']);
  assert.deepEqual(read('- 공연시간: 화,목,금 20:00\n- 3차 티켓 오픈 일시: 2026년 12월 18일(금) 오후 2시\n- 3차 티켓 오픈 공연 기간: 2027년 1월 12일(화) ~ 31일(일)'), ['2026-12-18 14:00', null, null]);
  assert.deepEqual(read('■ 티켓오픈\n26.12.2.(수) 14시 오픈\n■ 오픈공연\n- 27.1.9.(토) 17:00 <김선욱 리사이틀>'), ['2026-12-02 14:00', null, null]);
  assert.deepEqual(read('※ 마지막 티켓 오픈 일시\n- NOL 유료회원(TOPING), 신시컴퍼니 : 2026년 11월 12일(목) 오후 2시\n- NOL 일반회원 : 2026년 11월 12일(목) 오후 3시'), ['2026-11-12 15:00', 'NOL 유료회원, 신시컴퍼니 선예매', '2026-11-12 14:00']);
  assert.deepEqual(read('티켓 오픈 일정은 추후 공지합니다.\n공연일시 : 2027.1.9(토) 17:00'), [null, null, null]);
});

test('세종문화회관과 예술의전당의 티켓 오픈 공지를 읽는다', () => {
  const list = `<tr><td class="num">409</td><td class="link"><a href="/portal/bbs/B0000049/view.do?nttId=50306&menuNo=200440&pageIndex=1">뮤지컬 &lt;해밀턴> 내한공연–서울 2차 티켓오픈 안내</a></td>
    <td class="line">2026-12-21</td> <td class="line">2026-12-30 14:00</td><td class="top"></td></tr>`;
  assert.deepEqual(parseSejongList(list), [{
    id: 'sejong-50306', site: '세종문화회관', title: '뮤지컬 <해밀턴> 내한공연–서울 2차', openAt: '2026-12-30 14:00', written: '2026-12-21',
    url: 'https://www.sejongpac.or.kr/portal/bbs/B0000049/view.do?nttId=50306&menuNo=200440',
  }]);
  const view = (when) => `<th>티켓오픈회차</th><td>2027년 2월 11일(목) ~ 3월 1일(월)</td></tr><ul><li>공연명 :&nbsp;뮤지컬 &lt;해밀턴&gt;</li><li>공연일시 :&nbsp;${when}</li><li>공연장소 : 세종문화회관 대극장</li>`;
  assert.deepEqual(parseSejongDetail(view('2027년 1월 21일 ~ 3월 20일'), '2026-12-21'), { showWhen: '1.21(목)–3.20(토)', venue: '세종문화회관 대극장' });
  assert.equal(parseSejongDetail(view('1/13(수) 19:30<br>1/14(목) 19:30<br>1/17(일) 15:00'), '2026-12-01').showWhen, '1.13(수)–17(일)');

  const row = (more) => ({ SN: 82354, PROGRAM_SUBJECT: '정한빈 피아노 리사이틀', TICKET_OPEN_DATE: '2026-12-29', BEGIN_DATE: '2027.02.27', END_DATE: '2027.02.27', PLACE_NAME: 'IBK기업은행챔버홀', CATEGORY_SECONDARY_NAME: '클래식', ...more });
  const rows = parseSacList(JSON.stringify({ paging: { result: [row(), row({ SN: 1, CATEGORY_SECONDARY_NAME: '전시' }), row({ SN: 2, TICKET_OPEN_DATE: '2026-12-16' })] } }), '2026-12-29');
  assert.deepEqual(rows.map((r) => [r.id, r.field, r.showWhen, r.venue]), [['sac-82354', 'classic', '2.27(토)', '예술의전당 IBK기업은행챔버홀']]);
  const notice = (text) => `<span>유료회원 선예매 티켓오픈공지</span><dl><dd>※ 티켓 오픈<br />${text}</dd></dl><span>알립니다.</span> 2027년 2월 27일(토) 오후 5시`;
  assert.deepEqual(parseSacDetail(notice('예술의전당 유료회원 : 2026년 12월 29일(화) 오후 4시<br />예술의전당 일반회원 : 2026년 12월 30일(수) 오후 4시'), '2026-12-29'),
    { openAt: '2026-12-30 16:00', presaleName: '예술의전당 유료회원 선예매', presaleAt: '2026-12-29 16:00' });
  assert.deepEqual(parseSacDetail(notice('유료회원(골드,블루,그린): 01월 13일(수) 오후 2시 - 예술의전당 일반회원(싹틔우미): 01월 14일(목) 오후 2시'), '2027-01-13'),
    { openAt: '2027-01-14 14:00', presaleName: '유료회원 선예매', presaleAt: '2027-01-13 14:00' });
  assert.throws(() => parseSacList('{"paging":{"result":[]}}', '2026-12-29'), /읽지 못했어요/);
});

test('세종예술의전당의 티켓 오픈 일정을 읽는다', () => {
  const row = (id, title, day) => `<tr><td>1</td><td scope="row" class="tit"><a href="https://www.sjac.or.kr/base/nrr/performance/read?performanceNo=${id}&menuLevel=2&menuNo=76" target="_blank" title="${title} 상세페이지 링크 버튼 - 새창 열기">
    ${title.replace('<', '&lt;').replace('>', '&gt;')}</a></td><td scope="row" class="date"><span>티켓오픈일</span>
    ${day}</td></tr>`;
  const list = `<tr><th>제목</th></tr>${row(752, '이 무지치 신년음악회', '2026.12.18')}${row(748, '뮤지컬 <캣츠>', '2026.12.16')}${row(1, '어린이 뮤지컬 <숲>', '2026.12.16')}`;
  assert.deepEqual(parseSjacList(list).map((r) => [r.id, r.title, r.written]), [['sjac-752', '이 무지치 신년음악회', '2026-12-18'], ['sjac-748', '뮤지컬 <캣츠>', '2026-12-16']]);
  assert.throws(() => parseSjacList('<html>점검 중</html>'), /세종예술의전당 티켓 오픈 공지를 읽지 못했어요/);
  const view = '<li>티켓오픈일정</li><li>예매안내</li><div class="show-view"><h3><div>뮤지컬 &lt;캣츠&gt;</div></h3><ul><li><strong>기간</strong>\n<div>2027.01.22 ~ 2027.01.24</div></li><li><strong>일시</strong><div>19:30</div></li></ul><p>티켓오픈 : 2026.12.16.(수) 14:00 예정</p><p>※14시 정각에 티켓 오픈하오니 미리 로그인 후 예매 서비스 이용 부탁드립니다.</p>';
  assert.deepEqual(parseSjacDetail(view, '2026-12-16'), { openAt: '2026-12-16 14:00', presaleName: null, presaleAt: null, showWhen: '1.22(금)–24(일)' });
});

test('클럽발코니의 티켓 오픈 소식을 읽는다', () => {
  const box = (id, title, day, text) => `<div class="box_cont"><p class="subject"><a href="javascript:mariExec('view@view','${id}');">${title}</a> </p>
    <p class="date">${day}</p><p class="main_cont">${text}</p></div>`;
  const list = box(1180, '[티켓오픈] 김선욱 베토벤 피아노 소나타 전곡 I, II', '2026-11-11', '유료회원 선오픈 : 11월 18일 (수) 11AM - 4PM<br>\n일반오픈 : 11월 20일 (금) 2PM') + box(1181, '2027 유료회원 혜택 안내', '2026-11-12', '');
  const [row, ...others] = parseBalconyList(list);
  assert.equal(others.length, 0, '티켓 소식이 아닌 글은 뺀다');
  assert.deepEqual([row.id, row.title, row.openAt, row.presaleName, row.presaleAt], ['balcony-1180', '김선욱 베토벤 피아노 소나타 전곡 I, II', '2026-11-20 14:00', '유료회원 선예매', '2026-11-18 11:00']);
  assert.throws(() => parseBalconyList('<html>점검 중</html>'), /클럽발코니 티켓 오픈 공지를 읽지 못했어요/);
  const body = (days) => `<div id="boardcnt"><!--TITLE START--><tr><td>유료회원 선오픈 : 11월 18일 (수) 11AM</td></tr><tr><td>김선욱 베토벤</td></tr>${days.map((d) => `<tr><td>· ${d}</td></tr>`).join('')}<tr><td>· 예술의전당 콘서트홀</td></tr><tr><td>· R 11만원 | S 8만원</td></tr>`;
  assert.deepEqual(parseBalconyDetail(body(['2027년 1월 13일(수), 3월 27일(토) | 평일 오후 7시 30분']), '2026-11-11'), { showWhen: '1.13(수)–3.27(토)', venue: '예술의전당 콘서트홀' });
  assert.deepEqual(parseBalconyDetail(body(['6월 20일(일) 오후 5시', '6월 23일(수) 오후 5시']), '2026-11-11'), { showWhen: '6.20(일)–23(수)', venue: '예술의전당 콘서트홀' }, '반년 넘게 남은 공연도 요일로 해를 맞춘다');
  assert.deepEqual(parseBalconyDetail('<div id="boardcnt"><img src="포스터.jpg"></div>', '2026-11-11'), {});
});

test('같은 예매 시스템을 쓰는 세 곳과 신시컴퍼니의 공지를 읽는다', () => {
  const page = (rows) => `<script>new Vue({\n data: ${JSON.stringify({ BoardID: 1, ArticleTitles: rows })},\n methods: {} })</script>`;
  const arko = parseArkoList(page([
    { ArticleID: 1, GenreName: '연극', Title: '즐거운 생활 ＜살아가기에 알맞은 서식지＞ - 2026년 창작산실 올해의신작 연극 예매 오픈 안내', PerformanceOpenTime: '2026.12.22.(화) 14:00', CreateDate: '2026.12.17' },
    { ArticleID: 2, GenreName: '음악', Title: '＜2027 광석이 다시 만나기 - 경연＞ 예매 오픈 안내', PerformanceOpenTime: '2026.12.30.(수) 14:00', CreateDate: '2026.12.25' },
    { ArticleID: 3, GenreName: '연극', Title: '2027 아시테지 쇼케이스 ＜창작의 돋움전＞ 예매 오픈 안내', PerformanceOpenTime: '2026.12.29.(화) 10:00', CreateDate: '2026.12.25' },
    { ArticleID: 4, GenreName: '무용', Title: '＜안녕＞ 예매 오픈 안내', PerformanceOpenTime: '2026.12.22.(화) 15:00', CreateDate: '2026.12.18' },
  ]));
  assert.deepEqual(arko.map((r) => [r.id, r.title, r.openAt, r.written]), [['arko-1', '연극 <살아가기에 알맞은 서식지>', '2026-12-22 14:00', '2026-12-17'], ['arko-2', '2027 광석이 다시 만나기 - 경연', '2026-12-30 14:00', '2026-12-25']], '어린이 공연과 무용은 뺀다');

  const notices = page([
    { ArticleID: 5, CategoryName: '티켓', Title: '[티켓오픈] 연극 <두 번째 아이> 3차 티켓 오픈 안내', CreateDate: '2026-12-11' },
    { ArticleID: 6, CategoryName: '대관', Title: '2차 수시대관 신청 오픈 안내', CreateDate: '2026-12-23' },
    { ArticleID: 7, CategoryName: '티켓', Title: '기획공연 [양인모 리사이틀 -부산 ] 공연 취소 안내', CreateDate: '2026.12.09' },
  ]);
  const [ticket, call, ...others] = parseLgList(notices);
  assert.deepEqual([ticket.id, ticket.title, ticket.written, others.length], ['lgart-5', '연극 <두 번째 아이> 3차', '2026-12-11', 0]);
  assert.deepEqual(call, { call: true, title: '기획공연 [양인모 리사이틀 -부산 ] 공연 취소 안내', written: '2026-12-09', url: 'https://www.lgart.com/community/ko/notice/7', venue: 'LG아트센터' }, '취소 공지는 제목만 넘긴다');
  const busan = ['2027년 1월 기획 공연 -"김선욱 베토벤 피아노 소나타 리사이틀" 티켓 오픈 공지', '기획공연 [오페라 갈라콘서트 (겨울) <마술피리>] 티켓 오픈 공지', '[김선욱 베토벤 피아노 소나타 리사이틀 ] 추가 좌석 오픈 안내'];
  assert.deepEqual(parseBusanList(page(busan.map((Title, i) => ({ ArticleID: i, CategoryName: '티켓', Title, CreateDate: '2026.12.28' })))).map((r) => r.title),
    ['김선욱 베토벤 피아노 소나타 리사이틀', '오페라 갈라콘서트 (겨울) <마술피리>', '김선욱 베토벤 피아노 소나타 리사이틀 추가 좌석']);
  const lines = (text) => linesOf(text);
  assert.equal(busanShowDay(lines('<p>■ 오픈공연</p><p>- 27.1.9.(<b>토</b>) 17:00 &lt; 김선욱 &gt;</p><p>■ 관람연령</p>'), '2026-11-26'), '1.9(토)');
  assert.equal(busanShowDay(lines('<p>■ 오픈공연</p><p>- 1.9.(토) 17:00 가</p><p>- 1.16.(토) 17:00 나</p><p>■ 관람연령</p>'), '2026-11-26'), null, '여러 공연이 함께 열리면 날짜를 적지 않는다');
  assert.equal(pageData('<html>점검 중</html>', 'ArticleTitles'), null);
  assert.throws(() => parseLgList('<html>점검 중</html>'), /LG아트센터 티켓 오픈 공지를 읽지 못했어요/);

  const cell = (id, title, day) => `<td class='tit'><span><a href='/Home/Community/Notice.aspx?mode=v&tab=3&IdArticle=${id}'>${title}</a></span></td><td>${day}</td><td>640</td>`;
  assert.deepEqual(parseSeenseeList(cell(1, '[예매 마감 안내] 뮤지컬<시카고> 티켓 예매/취소 마감 시간 안내', '2026.12.21') + cell(2, '뮤지컬<시카고> 3차 티켓 오픈 안내', '2026.12.08')).map((r) => [r.id, r.title, r.written]), [['seensee-2', '뮤지컬<시카고> 3차', '2026-12-08']]);
  assert.deepEqual(parseSeenseeDetail('<!-- //viewInfo --><p>※ 3차 티켓 오픈 일시 : 2026년 12월 16일(수) 오후 2시</p><p>- 공연 일정 : 2026년 12월 5일(토) ~ 2027년 3월 14일(일)</p><p>- 공연 장소 : LG아트센터 서울</p>', '2026-12-08'),
    { openAt: '2026-12-16 14:00', presaleName: null, presaleAt: null, showWhen: '12.5(토)–3.14(일)', venue: 'LG아트센터 서울' });
});

test('공지를 받는 곳은 저마다 따로 받고, 이미 읽은 공지는 다시 열지 않는다', async (t) => {
  const db = tempDb(t);
  const start = new Date('2026-12-28T03:00:00Z');
  const opened = [];
  const row = (id, title, more) => ({ id, title, url: 'https://example.com', ...more });
  const list = [row('y1', '2027 IVE 콘서트', { openAt: '2026-12-30 20:00', presaleName: null, presaleAt: null }), row('y2', '알 수 없는 밤', { openAt: '2026-12-30 20:00' }), row('y3', '뮤지컬 <지난 뮤지컬>', { openAt: '2026-12-01 14:00' })];
  let openAt = '2026-12-29 14:00';
  const read = (site, rows, detail) => ({ pause: 0, listOpenings: async () => rows, getOpening: async ({ id }) => { opened.push(id); return detail(); } });
  const sites = {
    yes24: { name: 'YES24', whole: true, read: read('YES24', list, () => ({ title: null, showWhen: '1.29(금)', venue: 'KSPO DOME' })) },
    lgart: { name: 'LG아트센터', read: read('LG아트센터', [row('l1', '연극 <두 번째 아이> 3차')], () => ({ openAt, presaleName: null, presaleAt: null, showWhen: '12.8(화)–3.28(일)', venue: 'LG아트센터' })) },
    busan: { name: '부산콘서트홀', read: read('부산콘서트홀', [row('b1', '위대한 베토벤', { field: 'classic' }), row('b2', '김선욱 리사이틀', { field: 'classic' })], () => ({ openAt: null })) },
    sac: { name: '예술의전당', read: { listOpenings: async () => { throw new RemoteError('예술의전당에 응답이 없어요.'); } } },
    sejong: { name: '세종문화회관', read: { listOpenings: async () => { throw new Error('꺼 둔 곳은 부르지 않는다'); } } },
  };
  saveSettings(db, { sitesOff: ['sejong'] });
  const run = (hours) => collect({ db, secrets: {}, now: new Date(start.getTime() + hours * 3600000), sites });
  const saved = () => db.prepare('SELECT id, site, open_at, venue, artist FROM openings ORDER BY id').all().map((o) => Object.values(o).join('|'));
  const status = await run(0);
  assert.deepEqual(saved(), ['l1|LG아트센터|2026-12-29 14:00|LG아트센터|두 번째 아이', 'y1|YES24|2026-12-30 20:00|KSPO DOME|IVE', 'y2|YES24|2026-12-30 20:00||'], '시각을 못 읽은 공지와 이미 열린 지 오래된 공지는 두지 않는다');
  assert.deepEqual(opened, ['y1', 'l1', 'b1', 'b2'], '다루는 장르의 공지만 연다');
  assert.deepEqual([status.yes24.count, status.yes24.matched, status.sac.ok, status.sejong], [2, 1, false, undefined]);

  opened.length = 0;
  await run(4);
  assert.deepEqual(opened, [], '공연 일정을 받을 때마다 받지는 않는다');
  openAt = '2026-12-29 16:00';
  await run(11);
  assert.deepEqual(opened, ['l1', 'b1', 'b2'], '목록에 시각이 없는 곳은 바뀌었는지 다시 본다');
  assert.match(saved()[0], /16:00/);

  opened.length = 0;
  list.splice(0, 2, row('y2', '알 수 없는 밤', { openAt: '2026-12-30 20:00' }));
  await run(40);
  assert.deepEqual(opened, ['b1', 'b2'], '이미 열린 티켓의 공지는 다시 열지 않는다');
  assert.deepEqual(saved().map((line) => line.split('|')[0]), ['l1', 'y2'], '목록을 모두 보여 주는 곳에서 사라진 공지는 지운다');
});

test('예매처와 공연장은 아침과 저녁에 한 번씩만 읽고, 이쪽 인터넷이 끊겼을 때만 곧 다시 읽는다', async (t) => {
  const db = tempDb(t);
  const asked = [];
  let broken = {};
  const site = (id) => ({ name: id, read: { pause: 0, listOpenings: async () => { asked.push(id); if (broken[id]) throw broken[id]; return []; } } });
  const sites = { a: site('a'), b: site('b') };
  const run = async (time) => { asked.length = 0; await collect({ db, secrets: {}, shows: false, now: fromKst(`2026-12-${time}`), sites }); return asked.join(''); };
  assert.deepEqual([await run('28 08:30'), await run('28 09:00'), await run('28 12:00'), await run('28 17:59')], ['ab', 'ab', '', '']);
  broken = { a: new RemoteError('a가 오류를 돌려줬어요 (403).', { status: 403 }) };
  assert.deepEqual([await run('28 18:00'), await run('28 19:00'), await run('28 22:00')], ['ab', '', ''], '열리지 않은 곳도 다음 때까지 두드리지 않는다');
  broken = { a: new RemoteError('a에 연결하지 못했어요.'), b: new RemoteError('b에 연결하지 못했어요.') };
  assert.deepEqual([await run('29 09:00'), await run('29 09:10')], ['ab', '']);
  broken = {};
  assert.deepEqual([await run('29 10:00'), await run('29 11:00'), await run('29 23:00')], ['ab', '', 'ab']);
});

test('열리지 않은 공지는 한 번 더 열어 보고, 그래도 안 되면 알리고 다음 수집 때 다시 본다', async (t) => {
  const db = tempDb(t);
  const start = new Date('2026-12-28T03:00:00Z');
  const lost = () => new RemoteError('응답이 없어요.', { retry: true });
  const broken = new Map(); // 공지마다 앞으로 몇 번 안 열릴지
  const opened = [];
  const read = (rows, detail) => ({
    pause: 0,
    listOpenings: async () => rows,
    getOpening: async ({ id }) => { opened.push(id); if (broken.get(id) > 0) { broken.set(id, broken.get(id) - 1); throw lost(); } return detail[id]; },
  });
  const open = (openAt, more) => ({ openAt, presaleName: null, presaleAt: null, showWhen: null, venue: null, ...more });
  const sites = {
    sac: { name: '예술의전당', read: read([{ id: 's1', title: '정한빈 피아노 리사이틀', field: 'classic', url: '' }, { id: 's2', title: '위대한 베토벤', field: 'classic', url: '' }, { id: 's3', title: '송년 음악회', field: 'classic', url: '' }],
      { s1: open('2026-12-30 16:00'), s2: open('2026-12-30 15:00'), s3: { openAt: null } }) },
    sejong: { name: '세종문화회관', read: read([{ id: 'j1', title: '뮤지컬 <해밀턴> 2차', openAt: '2026-12-30 14:00', url: '' }], { j1: open('2026-12-30 14:00', { presaleName: '유료회원', presaleAt: '2026-12-29 14:00' }) }) },
  };
  const run = (hours) => collect({ db, secrets: {}, now: new Date(start.getTime() + hours * 3600000), sites });
  const saved = () => db.prepare('SELECT id, open_at, presale_at FROM openings ORDER BY id').all().map((o) => `${o.id} ${o.presale_at ?? '-'} ${o.open_at}`);

  broken.set('s1', 1).set('s2', 2).set('j1', 2);
  let status = await run(0);
  assert.deepEqual(saved(), ['j1 - 2026-12-30 14:00', 's1 - 2026-12-30 16:00'], '목록에 시각이 있는 공지는 우선 그 시각으로 둔다');
  assert.equal(status.sac.note, '공지 1건이 열리지 않아서 다음에 다시 봐요. 공지 1건은 티켓이 언제 열리는지 읽지 못했어요.');
  assert.deepEqual([status.sac.ok, status.sac.again, status.sejong.again], [true, ['s2'], ['j1']]);

  opened.length = 0;
  status = await run(6);
  assert.deepEqual(opened, ['s1', 's2', 's3', 'j1'], '저녁에 읽을 때 다시 본다');
  assert.deepEqual(saved(), ['j1 2026-12-29 14:00 2026-12-30 14:00', 's1 - 2026-12-30 16:00', 's2 - 2026-12-30 15:00']);
  assert.deepEqual([status.sac.again, status.sejong.again, status.sejong.note], [undefined, undefined, undefined]);

});

test('수집처의 이름은 그곳에서 읽은 공지의 이름과 같다', () => {
  assert.deepEqual(Object.values(SITES).map((site) => site.name), ['YES24', '세종문화회관', '예술의전당', '아르코·대학로예술극장', 'LG아트센터', '부산콘서트홀', '세종예술의전당', '클럽발코니', '신시컴퍼니']);
});
