// 무엇을 올릴지 고르는 규칙. 저장한 자료 대신 글감을 바로 넣어 본다.
import assert from 'node:assert/strict';
import test from 'node:test';
import { getAccount, putAccount, rulesOf } from '../src/accounts.js';
import { loadSamples } from '../src/collect.js';
import { composeMain } from '../src/compose.js';
import { toldOf } from '../src/facts.js';
import { GENRES } from '../src/genres.js';
import { planAhead } from '../src/plan.js';
import { X_LIMIT, looksLikeUrl, weight } from '../src/text.js';
import { addDays, fromKst } from '../src/time.js';
import { chooseTopic, factsOf, listTopics, makeTopic, mergeOpenings, pickTopic, readTopicData } from '../src/topics.js';
import { showOf, tempDb } from './helpers.js';

const ALL = Object.keys(GENRES);
const NOW = fromKst('2026-12-28 12:00');

/** 계정 하나가 글을 고를 때 보는 자료. known은 아티스트 목록에 있는 이름들 */
const dataOf = ({ known = [], times = ['12:00'], extra = false, dailyMax = 5, categories = ALL, shows = [], ...more } = {}) => ({
  rules: { id: 1, mode: 'test', categories, times, extra, dailyMax }, shows: shows.toSorted((a, b) => a.start_date.localeCompare(b.start_date)), openings: [], history: [], pins: [], tips: new Map(), ranks: {}, hidden: new Set(),
  known: new Map(known.map((name) => [name, { name, names: [name] }])), rankName: (row) => row.title, ...more,
});
/** 이 글감을 그때 올린 것으로 적는다. */
const told = (topic, at) => ({ ...topic, at, date: at.slice(0, 10) });
const write = (topic, today, ads = true) => composeMain(topic, { today, ads }).text;
const opening = (id, artist, openAt, more = {}) => ({ id, site: 'YES24', title: `${artist} 티켓`, open_at: openAt, presale_name: null, presale_at: null, show_when: null, venue: null, artist, category: 'idol', ...more });

/** 규칙대로 며칠을 이어서 고른다. [시각, 글감]들 */
function days(data, count, { from = '2026-12-28' } = {}) {
  const plan = planAhead([{ data }], { days: count, now: fromKst(`${from} 00:00`) });
  return plan.map(({ at, topic }) => [at, topic]);
}

test('60일 동안 매일 올려도 예시 공연을 모두 알리고, 글이 겹치지 않으며, 글자 수 안에 들어온다', (t) => {
  const db = tempDb(t);
  loadSamples(db, NOW);
  const id = putAccount(db, { name: '시험 계정', categories: ALL, times: ['12:00'] }, NOW);
  const [data] = readTopicData(db, [rulesOf(db, getAccount(db, id))]);
  const plan = days(data, 60).filter(([, topic]) => topic);
  const texts = plan.map(([at, topic]) => composeMain(topic, { artist: data.known.get(topic.artist), today: at.slice(0, 10), ads: true }).text);
  assert.equal(new Set(texts).size, texts.length);
  assert.equal(new Set(plan.map(([, topic]) => topic.topic)).size, texts.length);
  for (const text of texts) {
    assert.ok(weight(text) <= X_LIMIT, text);
    assert.equal(looksLikeUrl(text), false, text);
  }
  const items = new Set(plan.flatMap(([, topic]) => topic.items));
  assert.deepEqual(data.shows.filter((s) => s.start_date < '2027-02-26' && !items.has(s.id)).map((s) => s.title), []);
});

test('공연은 날짜가 가까운 이름부터 알리고, 투어는 한 글에 모은다', () => {
  const at = (artist, start, more) => showOf(artist, 'idol', `${artist} 콘서트`, { start_date: start, ...more });
  const shows = [at('먼 가수', '2027-02-20'), at('투어 가수', '2027-01-16', { area: '부산광역시', venue: '벡스코' }), at('투어 가수', '2027-01-09'), at('가까운 가수', '2027-01-02'), at('오늘 가수', '2026-12-28')];
  const plan = days(dataOf({ shows, known: ['먼 가수', '투어 가수', '가까운 가수'] }), 4);
  assert.deepEqual(plan.map(([, topic]) => [topic.kind, topic.artist, topic.items.length]), [['show', '가까운 가수', 1], ['show', '투어 가수', 2], ['show', '먼 가수', 1], ['tip', null, 1]], '오늘 시작하는 공연은 이미 늦었다');
  assert.match(write(plan[1][1], '2026-12-29'), /^📅 투어 가수 콘서트 일정\n\n1\.9\(토\) 서울 · 작은 공연장\n1\.16\(토\) 부산 · 벡스코\n/);
});

test('하나씩 알리면 늦는 공연이 생길 때만 여럿을 한 글에 모은다', () => {
  const shows = Array.from({ length: 9 }, (_, i) => showOf(`이름이 긴 가수 ${i}`, 'ballad', '콘서트', { start_date: '2027-01-02' }));
  const plan = days(dataOf({ shows }), 5);
  const lists = plan.filter(([, topic]) => topic.kind === 'list');
  assert.ok(lists.length >= 1 && lists.length < 5, plan.map(([, topic]) => topic.kind).join());
  const items = plan.flatMap(([, topic]) => topic.items).filter((item) => shows.some((s) => s.id === item));
  assert.deepEqual([items.length, new Set(items).size], [9, 9], '모두 한 번씩, 공연 전날까지');
  for (const [at, topic] of lists) {
    const text = write(topic, at.slice(0, 10));
    assert.ok(weight(text) <= X_LIMIT, text);
    assert.equal(topic.items.length, text.split('\n').filter((line) => line.startsWith('1.2')).length, '실은 공연만 알린 것으로 친다');
  }
  assert.equal(days(dataOf({ shows: shows.slice(0, 4) }), 4).every(([, topic]) => topic.kind === 'show'), true, '자리가 넉넉하면 하나씩 알린다');
});

test('모음 글의 제목은 담은 장르와 날짜에 맞춘다', () => {
  const list = (...rows) => {
    const shows = rows.map(([category, start], i) => showOf(`이름 ${i}`, category, '공연', { start_date: start }));
    return makeTopic(dataOf({ shows }), { kind: 'list', items: shows.map((s) => s.id) }, NOW);
  };
  const heads = [
    list(['idol', '2027-01-02'], ['idol', '2027-01-05']), list(['ballad', '2027-01-02'], ['retro', '2027-01-02']),
    list(['idol', '2027-01-02'], ['jazz', '2027-01-03'], ['band', '2027-01-30']), list(['musical', '2027-01-02'], ['play', '2027-01-03']),
  ].map((topic) => [topic.headline, topic.category]);
  assert.deepEqual(heads, [['다가오는 아이돌 콘서트 (1.2–1.5)', 'idol'], ['다가오는 발라드·추억의 가요 공연 (1.2)', null], ['다가오는 공연 (1.2–1.30)', null], ['곧 개막하는 뮤지컬·연극 (1.2–1.3)', null]]);
});

test('달이 바뀔 무렵 그 달의 내한 공연을 한 번 모아 알리고, 거기에 실은 공연도 하나씩 알린다', () => {
  const visit = (artist, start, more) => showOf(artist, 'world', `${artist} 내한공연`, { start_date: start, ...more });
  const shows = [
    ...Array.from({ length: 16 }, (_, i) => visit(`이름이 긴 가수 ${i + 1}`, `2027-01-${i + 12}`)), visit('마룬5', '2027-01-30', { venue: '킨텍스' }),
    visit('오사카 밴드', '2027-01-20', { area: '부산광역시', category: 'jpop' }), visit('오사카 밴드', '2027-01-21', { category: 'jpop' }), visit('다음 달 가수', '2027-02-01'), visit('국내 밴드', '2027-01-29', { category: 'band' }),
  ];
  const plan = days(dataOf({ shows }), 24, { from: '2026-12-24' });
  const months = plan.filter(([, topic]) => topic.kind === 'month');
  assert.deepEqual(months.map(([at, topic]) => [at, topic.items, topic.headline, topic.category]), [['2026-12-25 12:00', ['month:2027-01'], '1월 내한 공연 18팀', 'world']]);
  const [[, topic]] = months;
  const text = write(topic, '2026-12-25');
  assert.match(text, /^🌏 1월 내한 공연 18팀\n\n1\.12\(화\) 이름이 긴 가수 1\n[^]+\n1\.30\(토\) 마룬5\n외 \d+팀\n\n/, '공연장이 큰 공연은 뒤에 열려도 싣는다');
  assert.equal(topic.shows.length + topic.rest, 18);
  const alone = new Set(plan.flatMap(([, { items }]) => items));
  assert.deepEqual(shows.filter(({ id }) => !alone.has(id)), [], '모음에 실었어도 따로 알린다');
  assert.deepEqual(toldOf(topic)[0].facts, { 날짜: '1.12(화)' });

  const late = dataOf({ shows, history: [] });
  assert.equal(pickTopic(late, fromKst('2027-01-04 12:00')).kind, 'month');
  assert.equal(pickTopic(late, fromKst('2027-01-05 12:00')).kind, 'show', '그 달이 며칠 지나면 모으지 않는다');
  assert.equal(pickTopic(dataOf({ shows: shows.slice(0, 4) }), fromKst('2026-12-28 12:00')).kind, 'show', '몇 팀뿐이면 모으지 않는다');
  assert.match(write(makeTopic(dataOf({ shows: shows.slice(16) }), { kind: 'month', items: ['month:2027-01'] }, NOW), '2026-12-28'), /\n1\.20\(수\)부터 오사카 밴드\n1\.30\(토\) 마룬5\n\n.+\n자료 KOPIS\n#내한공연$/);
  assert.equal(pickTopic(dataOf({ shows: shows.filter((s) => s.category === 'world'), categories: ['band', 'world'] }), NOW).headline, '1월 해외 가수 내한 17팀', 'J-POP을 다른 계정이 맡았으면 전체인 것처럼 적지 않는다');
});

test('뮤지컬, 연극, 클래식은 예매 순위에 들었거나 아는 이름만 따로 알리고, 나머지는 새 소식이 없는 날 장르마다 모은다', () => {
  const stage = (name, category, more) => showOf(name, category, name, { field: category, ...more });
  const shows = [
    ...['가', '나', '다', '라'].map((name) => stage(`작은 연극 ${name}`, 'play')), ...['가', '나'].map((name) => stage(`작은 뮤지컬 ${name}`, 'musical')),
    stage('해밀턴', 'musical', { rank: 9, ranked: 1, start_date: '2027-01-06', end_date: '2027-03-01' }), stage('손열음', 'classic', { start_date: '2027-01-07' }),
  ];
  const plan = days(dataOf({ shows, known: ['손열음'] }), 5);
  assert.deepEqual(plan.map(([, topic]) => [topic.kind, topic.artist ?? topic.headline]), [
    ['show', '해밀턴'], ['show', '손열음'], ['small', '곧 개막하는 연극 (1.5)'], ['tip', '콘서트 가기 전 챙길 것'], ['tip', '티켓팅 전날 해 둘 것'],
  ], '셋이 안 되는 장르는 모으지 않는다');
  assert.equal(plan[0][1].reason, '공연 9일 전 · 예매 9위');
  assert.equal(plan[2][1].items.length, 4);
});

test('새로 나온 공연은 새 일정이라고 알리고, 다가오면 한 번 더 알린다', () => {
  const show = (more) => showOf('이영지', 'hiphop', '이영지 콘서트', { start_date: '2027-02-13', end_date: '2027-02-14', venue: '올림픽공원 올림픽홀', registered: '2026-12-27 16:39', ...more });
  const data = dataOf({ shows: [show()], known: ['이영지'] });
  const first = pickTopic(data, NOW);
  assert.deepEqual([first.reason, first.fresh], ['새로 나온 공연 · 큰 공연장', true]);
  assert.match(write(first, '2026-12-28'), /^📢 이영지 콘서트 일정이 나왔어요\n/);
  assert.equal(pickTopic(dataOf({ shows: [show({ registered: '2026-12-20 10:00' })] }), NOW).fresh, false, '나온 지 닷새가 넘었다');
  assert.equal(pickTopic(dataOf({ shows: [show({ start_date: '2027-01-02', end_date: '2027-01-02' })] }), NOW).fresh, false, '바로 앞의 공연은 남은 날을 센다');

  const later = { ...data, history: [told(first, '2026-12-28 12:00')] };
  const on = (day) => pickTopic(later, fromKst(`${day} 12:00`));
  assert.equal(on('2027-02-04').kind, 'tip');
  const again = on('2027-02-05');
  assert.deepEqual([again.kind, again.reason], ['again', '다시 알림 · 공연 8일 전']);
  assert.match(write(again, '2027-02-05'), /^🎤 이영지 콘서트 D-8\n/);
  const twice = { ...later, history: [...later.history, told(again, '2027-02-05 12:00')] };
  assert.notEqual(pickTopic(twice, fromKst('2027-02-11 12:00')).kind, 'again', '다시 알리는 것은 한 번뿐이다');
});

test('오늘내일 열리는 티켓은 다음 글까지 기다리면 늦을 때 가장 먼저, 이미 알렸거나 여는 시각이 코앞이면 올리지 않는다', () => {
  const openings = [opening('m1', 'IVE', '2026-12-28 20:00', { site: '멜론티켓', show_when: '1.29(금)', venue: 'KSPO DOME' }), opening('m2', '세븐틴', '2026-12-31 20:00')];
  const shows = [showOf('아이브', 'idol', '아이브 콘서트', { start_date: '2026-12-29' })];
  const data = dataOf({ openings, shows });
  const first = pickTopic(data, NOW);
  assert.deepEqual([first.kind, first.items, first.reason], ['open', ['m1'], '티켓 오픈 당일']);
  assert.match(write(first, '2026-12-28', false), /^🎫 오늘, IVE 공연 티켓 오픈\n\n12\.28\(월\) 20:00 \(멜론티켓\)\nIVE 티켓\n공연 1\.29\(금\) KSPO DOME\n/);
  assert.equal(pickTopic({ ...data, history: [told(first, '2026-12-28 09:00')] }, NOW).kind, 'show');
  assert.equal(pickTopic(data, fromKst('2026-12-28 19:50')).kind, 'show', '십 분 뒤에 열리는 티켓은 알려도 늦다');
  assert.equal(pickTopic(dataOf({ openings: [opening('m3', 'IVE', '2026-12-29 20:00')], shows }), NOW).kind, 'show', '내일 알려도 되는 티켓보다 내일이면 늦는 공연이 먼저다');
});

test('티켓 오픈이 몰리면 들어가는 만큼만 알리고 나머지는 다음 글에서 알린다', () => {
  const openings = ['IVE', 'aespa', 'ITZY', 'NMIXX'].map((name, i) => opening(`y${i}`, name, `2026-12-29 1${i + 4}:00`, {
    title: `2027 ${name} WORLD TOUR 앙코르 콘서트 인 서울 스페셜 에디션 파이널`, show_when: '2027.3.6(토)–7(일)', venue: '올림픽공원 KSPO DOME (체조경기장) 특설무대',
  }));
  const plan = days(dataOf({ openings, times: ['09:00', '12:00'] }), 2).filter(([, topic]) => topic.kind === 'open');
  assert.ok(plan.length >= 2);
  assert.deepEqual(plan.flatMap(([, topic]) => topic.items).sort(), ['y0', 'y1', 'y2', 'y3']);
  for (const [at, topic] of plan) {
    const text = write(topic, at.slice(0, 10));
    assert.ok(weight(text) <= X_LIMIT, text);
    assert.equal(topic.events.every((e) => text.includes(e.title.slice(0, 12))), true, '알렸다고 적은 공연은 글에도 있다');
  }
  const long = opening('one', 'IVE', '2026-12-29 20:00', { title: '2027 IVE WORLD TOUR 앙코르 콘서트 인 서울 스페셜 에디션 파이널 그리고 마지막 이야기', presale_name: '글로벌 공식 팬클럽 선예매', presale_at: '2026-12-28 20:00', venue: '올림픽공원 KSPO DOME' });
  assert.ok(weight(write(pickTopic(dataOf({ openings: [long] }), NOW), '2026-12-28')) <= X_LIMIT);
});

test('여러 곳에서 알린 같은 티켓은 한 번만 알리고 살 수 있는 곳을 함께 적는다', () => {
  const at = '2026-12-29 14:00';
  const row = (id, site, artist, more) => opening(id, artist, at, { site, category: 'classic', ...more });
  const openings = [
    row('y', 'YES24', '프랑스 국립 오케스트라', { show_when: '3.20(토)' }),
    row('s', '예술의전당', '프랑스 국립 오케스트라 내한', { venue: '예술의전당 콘서트홀', presale_name: '유료회원 선예매', presale_at: '2026-12-28 14:00' }),
    row('y2', 'YES24', '해밀턴', { show_when: '12.21(월)–3.20(토)' }), row('j2', '세종문화회관', '해밀턴', { show_when: '2.11(목)–3.1(월)' }),
    row('b2', '부산콘서트홀', '해밀턴', { show_when: '4.2(금)–3(토)' }), row('y3', 'YES24', '해밀턴'),
  ];
  assert.deepEqual(mergeOpenings(openings).map((o) => o.ids.join()), ['y,s', 'y2,j2', 'b2,y3'], '투어처럼 공연 날짜가 겹치지 않거나 같은 곳에서 따로 알린 티켓은 묶지 않는다');
  const data = dataOf({ openings: openings.slice(0, 2) });
  const first = pickTopic(data, NOW);
  assert.deepEqual(first.items, ['y:pre', 's:pre', 'y', 's']);
  assert.match(write(first, '2026-12-28', false), /^🎫 오늘, 프랑스 국립 오케스트라 공연 티켓 오픈\n\n12\.28\(월\) 14:00 유료회원 선예매\n12\.29\(화\) 14:00 일반예매 \(YES24, 예술의전당\)\n프랑스 국립 오케스트라 티켓\n공연 3\.20\(토\) 예술의전당 콘서트홀\n/);
  assert.equal(pickTopic({ ...data, history: [told(first, '2026-12-28 09:00')] }, NOW, { extra: true }), null, '한쪽에서만 알린 것으로 남지 않는다');
  const lastLines = (more) => write(pickTopic(dataOf({ openings: [row('b', '부산콘서트홀', '김선욱', more)] }), NOW), '2026-12-28', false).split('\n').slice(3, 5).join('/');
  assert.equal(lastLines({ venue: '부산콘서트홀', show_when: '1.9(토)' }), '김선욱 티켓/공연 1.9(토) 부산콘서트홀');
  assert.equal(lastLines({ venue: '예술의전당 콘서트홀' }), '김선욱 티켓/장소 예술의전당 콘서트홀');
  assert.equal(lastLines({ venue: '부산콘서트홀' }), '김선욱 티켓/', '파는 곳과 같은 공연장은 다시 적지 않는다');
});

test('더 올리는 글은 새 소식만 한 건씩 알리고, 남은 자리가 모자라면 묶는다', () => {
  const openings = ['IVE', '세븐틴', '있지'].map((name, i) => opening(String(i), name, `2026-12-28 1${i + 6}:00`));
  const extra = (more) => pickTopic(dataOf({ openings, extra: true, ...more }), NOW, { extra: true });
  assert.deepEqual(extra().items, ['0']);
  assert.deepEqual(extra({ dailyMax: 2 }).items, ['0', '1', '2']);
  assert.equal(extra({ openings: [], shows: [showOf('아이브', 'idol', '아이브 콘서트', { start_date: '2027-03-01' })] }).kind, 'show');
  const known = showOf('아이브', 'idol', '아이브 콘서트', { start_date: '2027-01-02' });
  assert.equal(extra({ openings: [], shows: [known], history: [told({ kind: 'show', artist: '아이브', items: [known.id] }, '2026-12-10 12:00')] }), null, '다시 알리는 글과 잡다한 글은 새 소식이 아니다');
});

test('새 소식이 없는 날에는 예매 순위와 관람 준비 글을 번갈아 올리고, 다 올렸으면 쉰다', () => {
  const rows = ['이영지', '아이브', '세븐틴', '변진섭', '임영웅', '10CM'].map((title, i) => ({ id: `R${i}`, rank: i + 1, title, area: '서울', start: '2027-03-13', end: i ? '2027-03-13' : '2027-03-14' }));
  const ranks = (today) => ({ musical: { from: addDays(today, -7), to: addDays(today, -1), rows } });
  const base = dataOf({ categories: ['musical', 'play'], known: rows.map((r) => r.title) });
  const history = [];
  const kinds = [];
  for (let day = 0; day < 70; day += 1) {
    const today = addDays('2026-12-28', day);
    const data = { ...base, ranks: ranks(today), history: [...history], tips: new Map(history.filter((h) => h.kind === 'tip').map((h) => [h.items[0], h.date])) };
    const topic = pickTopic(data, fromKst(`${today} 12:00`));
    kinds.push(topic?.items[0] ?? '');
    if (!topic) continue;
    const text = write(topic, today);
    assert.ok(weight(text) <= X_LIMIT, text);
    assert.equal(looksLikeUrl(text), false, text);
    history.push(told(topic, `${today} 12:00`));
  }
  assert.deepEqual(kinds.slice(0, 4), ['rank:musical:2026-12-28', 'tip:seat', 'tip:ticketing', 'tip:winter']);
  for (const [i, kind] of kinds.entries()) if (kind.startsWith('tip:')) assert.ok(!kinds.slice(i + 1, i + 60).includes(kind), `${kind} ${i}`);
  assert.equal(kinds.filter((kind) => kind.startsWith('rank:')).length, 10, '예매 순위는 한 주에 한 번');
  assert.equal(kinds.some((kind) => /festival|lightstick|classic|standing/.test(kind)), false, '맡지 않은 장르나 철이 아닌 안내는 올리지 않는다');
  assert.ok(kinds.includes(''), '올릴 것이 없는 날은 쉰다');

  const rank = pickTopic({ ...base, ranks: ranks('2026-12-28') }, NOW);
  assert.match(write(rank, '2026-12-28', false), /^🏆 최근 한 주 뮤지컬 예매 순위\n\n1위 이영지 · 3\.13–3\.14 서울\n2위 아이브 · 3\.13 서울\n[\s\S]*\n자료 KOPIS · 12\.21–12\.27 발권 기준\n전체 관객 수와 다를 수 있어요\n#뮤지컬$/);
  assert.notEqual(pickTopic({ ...base, ranks: { musical: { ...ranks('2026-12-28').musical, to: '2026-12-20' } } }, NOW).kind, 'rank', '한 주 넘게 묵은 순위는 쓰지 않는다');
});

test('새 소식이 없는 날에는 소개를 확인해 둔 가수의 노래도 권하고, 곧 하는 공연이 있으면 함께 적는다', () => {
  const known = new Map([['IVE', 'idol'], ['aespa', 'idol'], ['TWICE', 'idol'], ['성시경', 'ballad'], ['소개 없는 가수', 'idol']].map(([name, category]) => [name, { name, names: [name], category }]));
  const shows = [showOf('aespa', 'idol', 'aespa 콘서트', { start_date: '2027-01-30', end_date: '2027-01-31', venue: 'KSPO DOME' })];
  const history = [told({ kind: 'show', artist: 'aespa', items: [shows[0].id] }, '2026-12-20 12:00'), told({ kind: 'tip', artist: null, items: ['tip:seat'] }, '2026-12-27 12:00')];
  const data = { ...dataOf({ categories: ['idol'], shows, history }), known };
  const first = pickTopic(data, NOW);
  assert.match(write(first, '2026-12-28'), /^🎧 오늘은 aespa 노래 어때요\?\n\n.+요\.\n\n(?:· .+\n){3}\n다음 공연 1\.30\(토\)–31\(일\) 서울 KSPO DOME\n\n앨범과 준비물 링크는 댓글에 있어요 \(광고\)\n자료 KOPIS\n#콘서트일정$/);
  assert.deepEqual(toldOf(first).map(({ id, facts }) => [id, facts]), [[shows[0].id, { 날짜: '1.30(토)–31(일)', 장소: 'KSPO DOME' }]], '적어 둔 날짜가 바뀌면 바로잡을 수 있게 남긴다');
  const songs = days(data, 20).filter(([, topic]) => topic?.kind === 'songs').map(([, topic]) => topic.artist);
  assert.deepEqual([songs[0], songs.toSorted()], ['aespa', ['IVE', 'TWICE', 'aespa']], '맡은 장르의 가수를 한 번씩만');
});

test('콘서트 순위 글에는 이 계정이 맡은 장르의 공연만 싣는다', () => {
  const shows = Array.from({ length: 8 }, (_, i) => showOf(`가수 ${i}`, i < 6 ? 'idol' : 'trot', '콘서트', { rank: i * 3 + 1, start_date: '2027-01-30' }));
  const history = [told({ kind: 'show', artist: null, items: shows.map((s) => s.id) }, '2026-12-27 12:00')];
  const ranks = { music: { from: '2026-12-21', to: '2026-12-27', rows: [] } };
  const pick = (categories) => pickTopic(dataOf({ categories, ranks, history, shows: shows.filter((s) => categories.includes(s.category)) }), NOW);
  const topic = pick(['idol']);
  assert.deepEqual([topic.headline, topic.category, topic.ranks.map((r) => r.rank)], ['예매 순위에 든 아이돌 콘서트', 'idol', [1, 4, 7, 10, 13, 16]]);
  assert.equal(pick(['trot']).kind, 'tip', '다섯이 안 되면 순위 글을 쓰지 않는다');
});

test('빼 둔 소식과 다른 시각에 올리기로 한 소식은 고르지 않는다', () => {
  const shows = ['하나', '둘', '셋'].map((name, i) => showOf(name, 'idol', `${name} 콘서트`, { start_date: `2027-01-0${i + 5}` }));
  const pick = (more) => pickTopic(dataOf({ shows, ...more }), NOW)?.artist;
  assert.equal(pick(), '하나');
  assert.equal(pick({ hidden: new Set([shows[0].id]) }), '둘');
  assert.equal(pick({ hidden: new Set([shows[0].id]), pins: [{ slot: '2026-12-30 12:00', kind: 'show', items: [shows[1].id] }] }), '셋');
});

test('사람이 정해 둔 것을 그대로 쓰고, 그사이 쓸 수 없게 됐으면 규칙대로 고르고 알려 준다', () => {
  const slot = '2026-12-28 12:00';
  const shows = ['하나', '둘'].map((name, i) => showOf(name, 'idol', `${name} 콘서트`, { start_date: `2027-01-0${i + 5}` }));
  const choose = (pin, more = {}) => {
    const { topic, text, by, note } = chooseTopic(dataOf({ shows, ...more, pins: [{ slot, items: [], text: null, facts: null, ...pin }] }), slot, NOW);
    return [topic?.artist ?? topic?.headline ?? null, text, by, Boolean(note)];
  };
  const second = { kind: 'show', items: [shows[1].id] };
  assert.deepEqual(choose(second), ['둘', null, 'me', false]);
  assert.deepEqual(choose({ kind: 'rest' }), [null, null, 'me', false]);
  assert.deepEqual(choose({ kind: 'text', text: '직접 쓴 글\n둘째 줄' }), ['직접 쓴 글', '직접 쓴 글\n둘째 줄', 'me', false]);
  const facts = factsOf(makeTopic(dataOf({ shows }), second, NOW));
  assert.deepEqual(choose({ ...second, text: '고친 글', facts }), ['둘', '고친 글', 'me', false]);
  const moved = [shows[0], { ...shows[1], venue: '다른 공연장' }];
  assert.deepEqual(choose({ ...second, text: '고친 글', facts }, { shows: moved }), ['둘', null, 'me', true], '장소가 바뀌었으면 고친 문구를 쓰지 않는다');
  assert.deepEqual(choose(second, { shows: shows.slice(0, 1) }), ['하나', null, 'rule', true], '공연이 사라졌다');
  const late = chooseTopic(dataOf({ shows, pins: [{ slot: '2026-12-27 12:00', kind: 'text', items: [], text: '오늘 만나요', facts: null }] }), '2026-12-27 12:00', NOW);
  assert.deepEqual([late.by, late.topic.artist], ['rule', '하나'], '하루 늦게 올리면 틀리는 말이 든 글은 쓰지 않는다');
});

test('고를 수 있는 글에는 며칠 뒤의 티켓과 이미 알린 공연까지 규칙이 고르는 순서대로 넣는다', () => {
  const shows = ['하나', '둘'].map((name, i) => showOf(name, 'idol', `${name} 콘서트`, { start_date: `2027-01-1${i + 5}` }));
  const data = dataOf({ shows, openings: [opening('far', '셋', '2027-01-03 20:00')], history: [told({ kind: 'show', artist: '하나', items: [shows[0].id] }, '2026-12-27 12:00')] });
  const found = listTopics(data, NOW);
  assert.equal(found[0].topic, pickTopic(data, NOW).topic);
  assert.deepEqual(found.filter((topic) => topic.kind !== 'tip').map((topic) => `${topic.kind} ${topic.artist}`), ['show 둘', 'open 셋', 'again 하나']);
  assert.equal(new Set(found.map((topic) => topic.topic)).size, found.length);
  assert.ok(found.every((topic) => write(topic, '2026-12-28')));
});

test('계정마다 맡은 장르와 올린 기록을 따로 보고, 관람 준비 글은 함께 센다', (t) => {
  const db = tempDb(t);
  loadSamples(db, NOW);
  const add = (account, kind, item, slot, mode = 'test') => db.prepare(`INSERT INTO posts (account, slot, mode, status, kind, topic, items, main_id, created_at, updated_at, posted_at)
    VALUES (?, ?, ?, 'posted', ?, ?, ?, 'id', '', '', ?)`).run(account, slot, mode, kind, `${kind}:${item}`, JSON.stringify([item]), fromKst(slot).toISOString());
  add(1, 'show', 'A', '2026-12-27 12:00');
  add(2, 'tip', 'tip:seat', '2026-12-26 12:00');
  add(1, 'show', 'B', '2026-12-25 12:00', 'live');
  const rules = (id, more) => ({ ...rulesOf(db, getAccount(db, id)), ...more });
  const [idol, jpop, live] = readTopicData(db, [rules(1), rules(2), rules(1, { mode: 'live' })]);
  assert.deepEqual([...new Set(idol.shows.map((s) => s.category))], ['idol']);
  assert.deepEqual([...new Set(jpop.shows.map((s) => s.category))].every((c) => ['jpop', 'world'].includes(c)), true);
  const sent = ({ history }) => history.flatMap((h) => h.items);
  assert.deepEqual([sent(idol), sent(jpop)], [['A'], ['tip:seat']]);
  assert.deepEqual([...idol.tips], [['tip:seat', '2026-12-26']]);
  assert.deepEqual([live.shows.length, sent(live), live.tips.size], [0, ['B'], 0], '실제로 올릴 때는 예시 공연과 시험 기록을 쓰지 않는다');
});
