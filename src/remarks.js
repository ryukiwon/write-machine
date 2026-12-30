// 일정에 곁들이는 말. 가수나 작품 소개, 이번 공연에서 눈여겨볼 점, 덕담을 고른다.
// 지어내지 않는다. 소개는 하나씩 확인해 둔 것(data/intros.txt)만 쓰고, 눈여겨볼 점은 공연 자료에 있는 것만 말한다.
// 공연을 본 적이 있거나 직접 갈 것처럼 말하지도 않는다.
import { readFileSync } from 'node:fs';
import { GENRES } from './genres.js';
import { daysBetween, monthDay, weekday } from './time.js';
import { shortArea } from './venues.js';

const NEAR_DAYS = 8; // 이 안으로 다가온 공연에는 가는 날을 챙겨 주는 말을 쓴다.
const LONG_RUN_DAYS = 28; // 이보다 오래 하는 뮤지컬과 연극은 서두르지 않아도 된다고 말한다.
const COUNT_WORDS = { 3: '사흘', 4: '나흘', 5: '닷새' };
const SAD = /추모|추도|추념|위령|위로|서거|타계|별세|희생|참사|민주화|[1-9]\d*\s?주기|故|memorial|[45][.·]\s?(?:3|16|18)(?!\d)|6[.·]\s?25/i; // 밝은 말이 어울리지 않는 공연

/** 이름마다 소개 한 문장(text)과 대표곡(songs) */
export function parseIntros(text) {
  const found = new Map();
  for (const line of text.split(/\r?\n/)) {
    if (!line.trim() || line.startsWith('#')) continue;
    const [name, intro, songs = ''] = line.split('|').map((part) => part.trim());
    found.set(name, { text: intro, songs: songs.split(' / ').filter(Boolean) });
  }
  return found;
}

let intros;
export function introOf(name) {
  intros ??= parseIntros(readFileSync(new URL('./data/intros.txt', import.meta.url), 'utf8'));
  return intros.get(name) ?? null;
}

/**
 * 비슷한 말 가운데 이번에 쓸 차례. 게시 시각과 계정으로만 정해서, 미리 보기와 실제 글이 같고 이어지는 글끼리는 다르다.
 * 하루가 지나면 13, 여섯 시간이 지나면 6만큼 나아가므로 말의 수는 2, 3, 6, 7, 13이 아니어야 되풀이되지 않는다.
 */
export const turnOf = (account, slot) => daysBetween('2026-01-01', slot.slice(0, 10)) * 13 + Number(slot.slice(11, 13)) + account;
const pick = (list, turn) => list[turn % list.length];

/* ---------- 이번 공연에서 눈여겨볼 점 ---------- */

const SMALL_VENUE = /소극장|롤링홀|벨로주|상상마당|클럽|프리즘홀|스트레인지프룻|언플러그드|생기스튜디오|벤더/;
const HUGE_VENUE = /고척|KSPO|올림픽체조|잠실|월드컵|주경기장|인스파이어/;
const CAPITAL = /서울|경기|인천/;

const hourOf = (show) => Number(/\((\d{1,2}):/.exec(show.times)?.[1] ?? NaN);

/** 제목에 적힌 것. 이 공연에만 있는 이야기라 먼저 쓴다. */
const BY_TITLE = [
  [/(?:첫|최초)\s*단독\s*내한/, ['한국에서 처음 여는 단독 공연이라 더 설레요.']],
  [/(?:첫|최초)\s*(?:번째\s*)?내한/, ['첫 내한이라 더 설레는 무대예요.', '한국 관객과 처음 만나는 자리예요.']],
  [/데뷔\s*쇼\s?케이스|debut\s*showcase/i, ['첫걸음을 함께 응원할 수 있는 자리예요.']],
  [/(?:첫|1st|first)\s*(?:번째\s*)?(?:단독\s*)?팬\s?미팅|(?:1st|first)\s*fan\s?-?meet/i, ['첫 팬미팅이라 더 특별한 자리예요.']],
  [/첫\s*(?:번째\s*)?단독\s*(?:콘서트|공연)|(?:1st|first)\s*(?:solo\s*)?concert/i, ['첫 단독 콘서트라 더 뜻깊은 무대예요.', '처음 여는 단독 콘서트라 기대가 커요.']],
  [/(\d+)\s?주년|(\d+)(?:st|nd|rd|th)\s*anniversary/i, (m) => [`${m[1] ?? m[2]}주년을 함께 축하하는 무대라 더 뜻깊어요.`, `${m[1] ?? m[2]}주년 기념이라 더 특별한 공연이에요.`]],
  [/생일|b-?day|birthday/i, ['생일을 함께 축하하는 자리예요.']],
  [/앙코르|앵콜|encore/i, ['지난 공연을 놓쳤다면 이번 앙코르가 기회예요.', '앙코르로 돌아온 무대라 더 반가워요.']],
  [/(?:투어|tour|콘서트|concert).*(?:파이널|\bfinale?\b)|(?:파이널|\bfinale?\b).*(?:투어|tour|콘서트|concert)/i, ['긴 여정을 마무리하는 무대라 놓치기 아쉬워요.']],
  [/어쿠스틱|acoustic|언플러그드\s?(?:콘서트|공연)|unplugged/i, ['어쿠스틱이라 목소리에 귀 기울이기 좋은 무대예요.']],
  [/(?:with|&|과|와|함께하는)\s*(?:\S+\s)?\S*(?:오케스트라|orchestra|심포니|필하모닉)/i, ['오케스트라와 함께라 소리가 더 풍성한 무대예요.'], 'songs'],
  [/팬\s?콘|fan\s?-?con/i, ['팬미팅과 콘서트를 한 번에 즐기는 자리예요.', '노래도 이야기도 넉넉한 팬콘서트예요.']],
  [/팬\s?미팅|fan\s?-?meet/i, ['콘서트보다 가까이에서 이야기 나누는 자리예요.', '노래에 이야기까지 더해지는 자리예요.']],
  [/카운트\s?다운|countdown/i, ['새해를 함께 맞이하는 공연이에요.']],
  [/송년/, ['한 해를 음악으로 마무리하기 좋은 자리예요.', '한 해의 끝을 함께하기 좋은 공연이에요.']],
  [/신년|새해/, ['새해를 음악으로 열기 좋은 자리예요.', '한 해의 시작을 함께하기 좋은 공연이에요.', '새해 첫 공연으로 고르기 좋아요.', '새 마음으로 듣기 좋은 신년 무대예요.']],
];

/** 공연 날짜에 얽힌 것. 그날 하루만 하는 공연에 쓴다. */
const BY_DAY = {
  '01-01': '새해 첫날을 음악으로 여는 무대예요.',
  '02-14': '밸런타인데이에 함께 가기 좋은 공연이에요.',
  '12-24': '크리스마스이브에 함께 가기 좋은 공연이에요.',
  '12-25': '크리스마스에 함께 가기 좋은 공연이에요.',
  '12-31': '한 해의 마지막 날을 음악과 함께 보낼 수 있어요.',
};

/** 어느 공연에나 있는 것(며칠 하는지, 어디서, 무슨 요일에) */
function* plainRemarks(show) {
  const { stage, events } = GENRES[show.category];
  const days = daysBetween(show.start_date, show.end_date) + 1;
  const day = weekday(show.start_date);
  const hour = hourOf(show);
  if (days === 1 && BY_DAY[show.start_date.slice(5)]) yield [BY_DAY[show.start_date.slice(5)]];
  if (stage && days >= LONG_RUN_DAYS) yield [`${monthDay(show.end_date)}까지 하니 천천히 날짜를 골라도 좋아요.`, `${monthDay(show.end_date)}까지 이어져서 일정 맞추기 좋아요.`];
  if (show.area && !CAPITAL.test(show.area)) yield [`${shortArea(show.area)}에서 만날 수 있어 더 반가운 무대예요.`, `${shortArea(show.area)}까지 찾아오는 반가운 공연이에요.`];
  if (!stage && COUNT_WORDS[days]) yield [`${COUNT_WORDS[days]} 동안 이어져서 날짜를 고르기 좋아요.`];
  if (!stage && SMALL_VENUE.test(show.venue)) yield ['가까이에서 듣는 작은 공연장이라 더 좋아요.', '무대와 객석이 가까운 공연장이에요.'];
  if (!stage && HUGE_VENUE.test(show.venue)) yield ['큰 공연장을 가득 채울 함성이 기대돼요.', '큰 무대라 볼거리도 기대돼요.'];
  if (!stage && days === 2) yield ['이틀 동안 열려서 날짜를 고를 수 있어요.', '이틀 가운데 편한 날로 골라 보세요.', '이틀이나 이어져서 더 반가워요.', '이틀이라 일정 맞추기가 조금은 쉬워요.'];
  if (days > 1) return;
  if (events && show.festival) yield ['여러 팀을 하루에 만날 수 있는 자리예요.'];
  if (day === 6) yield ['토요일이라 여유 있게 즐기기 좋아요.', '주말 나들이로 잡기 좋은 날이에요.', '토요일 하루를 음악으로 채우기 좋아요.', '주말에 열려서 더 반가운 공연이에요.'];
  if (day === 0 && hour < 18) yield ['일요일 낮 공연이라 월요일 걱정이 덜해요.', '일요일 낮을 음악으로 채우기 좋아요.'];
  if (day === 5 && hour >= 18) yield ['금요일 저녁이라 한 주를 마무리하기 좋아요.', '한 주 고생한 나에게 주는 선물로 좋아요.'];
  if (day >= 1 && day <= 4 && hour >= 19) yield ['퇴근하고 들르기 좋은 평일 저녁 공연이에요.', '평일 저녁을 특별하게 만들어 줄 공연이에요.'];
}

/** 이 공연을 두고 할 수 있는 말. own은 이 공연에만 있는 이야기라 먼저 쓰고, plain은 돌아가며 쓴다. 하나마다 바꿔 쓸 수 있는 문장 목록이다. */
export function remarksOn(show) {
  const title = show.title.normalize('NFKC');
  if (SAD.test(title)) return { own: [], plain: [] };
  const { plays, stage } = GENRES[show.category];
  const own = [];
  for (const [find, lines, only] of BY_TITLE) {
    const hit = find.exec(title);
    if (!hit || stage || (only === 'songs' && plays)) continue;
    own.push(typeof lines === 'function' ? lines(hit) : lines);
  }
  return { own, plain: [...plainRemarks(show)] };
}

/** 다시 알리는 글에서는 처음과 다른 이야기를 하도록 모두 섞어 돌아가며 쓴다. */
function remarkOn(show, kind, turn) {
  const { own, plain } = remarksOn(show);
  const lines = kind === 'again' ? [...own, ...plain].flat() : own[0] ?? plain.flat();
  return lines.length ? pick(lines, turn) : '';
}

/* ---------- 덕담 ---------- */

const WISHES = {
  going: ['즐거운 시간 보내세요!', '오래 기억할 하루가 되길 바라요.', '조심히 다녀오세요!', '좋은 추억 만들고 오세요!', '마음껏 즐기고 오세요!'],
  cold: [
    '추운 날이니 따뜻하게 입고 가세요!', '핫팩 하나 챙기면 든든해요.', '감기 조심하고 즐겁게 다녀오세요!', '장갑과 목도리 잊지 마세요!',
    '즐거운 시간 보내세요!', '빙판길 조심해서 다녀오세요!', '오래 기억할 하루가 되길 바라요.', '따뜻한 추억 만들고 오세요!',
  ],
  hot: ['더운 날이니 물을 꼭 챙기세요!', '시원하게 입고 즐겁게 다녀오세요!', '더위 조심하세요!', '손풍기 하나 챙기면 든든해요.'],
  waiting: [
    '달력에 미리 적어 두세요!', '기다리는 날들도 즐거우시길 바라요.', '함께 갈 사람에게도 알려 주세요!', '그날까지 건강하게 지내세요!',
    '기다리던 분들께 닿았으면 해요.', '좋은 하루 보내세요!', '기다림이 힘이 되길 바라요.', '반가운 소식이 됐으면 해요.',
  ],
  tickets: ['원하는 자리 꼭 잡으시길 바라요!', '티켓팅 성공을 빌어요!', '좋은 자리 잡으시길 응원할게요!', '이번엔 꼭 성공하세요!'],
  tour: ['가까운 곳을 골라 보세요!', '어느 도시에서 보고 싶나요?', '가까운 도시에도 오나요?', '여행 삼아 다녀와도 좋겠어요.', '편한 날짜와 도시를 골라 보세요!'],
  lists: [
    '마음에 드는 공연이 있나요?', '이번엔 어디로 갈까요?', '좋은 공연 만나시길 바라요!', '어떤 공연이 가장 끌리나요?',
    '누구와 함께 가고 싶나요?', '취향에 맞는 공연을 찾아보세요!', '기다리던 이름이 있나요?', '즐거운 계획 세우세요!',
  ],
  songs: ['여러분은 어떤 곡을 좋아하나요?', '좋은 음악과 함께 쉬어 가세요.', '또 어떤 곡이 떠오르나요?', '노래 한 곡이 힘이 되길 바라요.'],
  tips: ['즐거운 관람 되세요!', '준비 잘해서 즐겁게 보고 오세요!', '좋은 추억 만드세요!', '모두 무사히, 즐겁게 다녀오세요!'],
};

/** 올리는 날에 어울리는 인사. 그날에는 다른 덕담 대신 쓴다. */
const GREETINGS = {
  '12-24': ['따뜻한 크리스마스 보내세요!', '메리 크리스마스!', '즐거운 크리스마스 보내세요!', '소중한 사람과 따뜻한 하루 보내세요!'],
  '12-31': ['올 한 해도 고생 많으셨어요.', '따뜻한 연말 보내세요!', '한 해 마무리 잘하세요!', '새해에도 좋은 공연 많이 만나세요!'],
  '01-01': ['새해 복 많이 받으세요!', '건강하고 즐거운 새해 되세요!', '올해도 좋은 공연 많이 만나세요!', '새해에는 좋은 일이 가득하길 바라요.'],
};
GREETINGS['12-25'] = GREETINGS['12-24'];

/** 이 글에 어울리는 덕담 묶음의 이름. 곧 하는 공연이면 가는 날의 날씨에 맞춘다. */
function occasion({ kind, shows }, today) {
  if (kind === 'open') return 'tickets';
  if (kind === 'tip') return 'tips';
  if (kind === 'songs') return 'songs';
  if (kind === 'show' && shows.length > 1) return new Set(shows.map((show) => show.area)).size > 1 ? 'tour' : 'waiting';
  if (!['show', 'again'].includes(kind)) return 'lists';
  if (daysBetween(today, shows[0].start_date) > NEAR_DAYS) return 'waiting';
  const month = Number(shows[0].start_date.slice(5, 7));
  return month === 12 || month <= 2 ? 'cold' : month === 7 || month === 8 ? 'hot' : 'going';
}

function wishFor(topic, { today, turn }) {
  const name = occasion(topic, today);
  const greetings = ['tickets', 'cold', 'hot', 'going'].includes(name) ? null : GREETINGS[today.slice(5)];
  return pick(greetings ?? WISHES[name], turn);
}

/**
 * 이 글감에 곁들일 말. intro는 소개, remark는 이번 공연에서 눈여겨볼 점, wish는 덕담이고 할 말이 없으면 빈 글자다.
 * 다시 알리는 글(again)에서는 소개를 되풀이하지 않도록 공연 이야기를 먼저 쓴다.
 */
export function wordsFor(topic, { today, turn }) {
  const { kind, shows = [], artist } = topic;
  if (shows.some((show) => SAD.test(show.title.normalize('NFKC')))) return null;
  const intro = (['show', 'again', 'songs'].includes(kind) || (kind === 'open' && topic.events.length === 1)) && introOf(artist)?.text;
  const remark = ['show', 'again'].includes(kind) && shows.length === 1 ? remarkOn(shows[0], kind, turn) : '';
  return { intro: (kind === 'again' && remark ? '' : intro) || '', remark, wish: wishFor(topic, { today, turn }) };
}
