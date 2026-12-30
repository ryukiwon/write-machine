// 다루는 장르, 그리고 아티스트 목록에 없는 공연의 장르를 제목에서 알아내는 규칙
import { squeeze } from './text.js';

/**
 * 화면에는 적힌 순서대로 나온다. 앞의 여덟은 public/style.css에 제 색이 있고 나머지는 회색이다.
 * list: 모음 글의 제목. tag: 모음 글의 해시태그.
 * goods: 아티스트 전용 상품을 찾을 때 이름 뒤에 붙이는 말. 없으면 공용 상품만 쓴다.
 * plays: 연주가 본업이라 제목에 '오케스트라'나 '트리뷰트'가 있어도 본인 공연인 장르.
 * events: 가수가 아니라 행사 이름으로 찾는 장르. 제목에 출연 가수가 함께 있어도 행사 이름을 쓴다.
 * stage: 막을 올리는 공연. '뮤지컬 캣츠 개막'처럼 부른다.
 */
export const GENRES = {
  idol: { name: '아이돌', list: '아이돌 콘서트', goods: '공식 응원봉' },
  hiphop: { name: '힙합', list: '힙합 콘서트', goods: '앨범' },
  jpop: { name: 'J-POP', list: 'J-POP 내한', tag: '#내한공연', goods: '앨범' },
  trot: { name: '트로트', list: '트로트 콘서트', goods: '앨범' },
  ballad: { name: '발라드', list: '발라드 콘서트', goods: '앨범' },
  band: { name: '인디·밴드', list: '인디·밴드 공연', goods: '앨범' },
  world: { name: '해외 내한', list: '해외 가수 내한', tag: '#내한공연', goods: '앨범' },
  retro: { name: '추억의 가요', list: '추억의 가요 콘서트', goods: '앨범' },
  jazz: { name: '재즈', list: '재즈 공연', goods: '앨범', plays: true },
  classic: { name: '클래식·크로스오버', list: '클래식·크로스오버 공연', tag: '#클래식', goods: '앨범', plays: true },
  musical: { name: '뮤지컬', list: '개막 뮤지컬', tag: '#뮤지컬', events: true, stage: true },
  play: { name: '연극', list: '개막 연극', tag: '#연극', events: true, stage: true },
  festival: { name: '페스티벌·EDM', list: '페스티벌·EDM 공연', tag: '#페스티벌', events: true },
  subculture: { name: '서브컬처', list: '서브컬처 공연', events: true },
};

/** 한국에 온 해외 가수를 다루는 장르. 재즈와 클래식은 국내 연주자가 함께하는 공연이 많아서 넣지 않는다. */
export const FROM_ABROAD = ['jpop', 'world'];

export const CATEGORIES = Object.fromEntries(Object.entries(GENRES).map(([id, { name }]) => [id, name]));

const VISIT = /내한/;
const FESTIVAL = /페스티벌|페스타|festival|festa\b/i;
const FAN_FEST = /팬\s?페스|fan\s?fest/i;
const ENSEMBLE = /[^:,[\]()]*(?:교향악단|오케스트라|orchestra|필하모닉|philharmonic|심포니|symphony)/i;

// 위에서부터 보고 먼저 맞는 장르로 정한다.
const WORDS = [
  ['hiphop', /힙합|hip\s?-?hop/i],
  ['trot', /트로트|트롯/],
  ['jazz', /재즈|jazz/i],
  ['classic', ENSEMBLE],
  ['classic', /클래식|정기연주회|실내악|라흐마니노프|베토벤|모차르트|쇼팽|차이콥스키/],
  ['retro', /[78]0[89]0|[쎄세]시봉|추억의\s?(?:가요|콘서트)/],
];

const LEAD = /^(?:(?:제?\s?\d+\s?회|20\d{2}년?|\d{2}['’]|.*\spresents)\s+)+/i;
const TAIL = /\s*(?:(?:단독|전국\s?투어|정기|기념|연말|송년|신년|새해|앙코르|앵콜|내한)\s*)*(?:공연|콘서트|연주회|투어|concert|tour|live)(?:\s+in\s+.+)?$/i;
const COUNT = /\s*(?:vol\.?\s?\d.*|(?:\d+|첫|두|세|네|다섯|여섯|일곱|여덟|아홉|열)\s?번째)$/i;
const JUST_A_KIND = /^(?:재즈|힙합|트로트|트롯|클래식|뮤직)?\s?(?:콘서트|공연|페스티벌|페스타|음악회|연주회)$/;
const plain = (text) => text.replace(/\[[^\]]*\]|\([^)]*\)/g, ' ').replace(/(?<=\spresents)\s*[,:]/i, ' ');

/** 제목에서 지역, 회차, 부제를 떼고 부를 이름만 남긴다. key가 있으면 그 말이 든 토막을 먼저 고른다. */
function eventName(text, key) {
  const parts = plain(text).split(/[:,]|\s-\s/).map((part) => squeeze(part)).filter(Boolean);
  const part = parts.find((p) => key?.test(p) && !JUST_A_KIND.test(p)) ?? parts[0] ?? squeeze(text);
  const name = part.replace(LEAD, '').replace(/\s+with\s*\S.*$/i, '').replace(COUNT, '');
  const short = name.replace(TAIL, '');
  return (/의$/.test(short) ? name : short) || part; // '추억의 콘서트'에서 콘서트를 떼면 이름이 되지 않는다.
}

/** '비바두비 첫 내한공연 beabadoobee: …'에서 '비바두비' */
function visitorName(text) {
  const part = plain(text).split(/[:,]/).find((p) => VISIT.test(p)) ?? '';
  return squeeze(part.replace(/(?:(?:첫|최초|단독|앙코르|\d+년\s?만의)\s*)*내한.*$/, '').trim().replace(LEAD, ''));
}

const WORK = /^(?:\[[^\]]*\]\s*)?(?:\S+\s+){0,2}?(?:뮤지컬|연극)\s*(?=[<〈《[「『'"‘“])/;
const WORK_BARE = /^(?:\[[^\]]*\]\s*)?(?:뮤지컬|연극)\s+(?!갈라|배우|콘서트|스타|OST|넘버|음악|명곡|하이라이트)([^:(-]+?)(?=\s*(?:$|[:(-]|\d+차|내한|프리뷰|마지막))/i;
const THE_MUSICAL = /^.+?\s(?:더\s?뮤지컬|the musical)/i;
const CLOSE = { '<': '>', '〈': '〉', '《': '》', '[': ']', '「': '」', '『': '』', "'": "'", '"': '"', '‘': '’', '“': '”' };

/** '뮤지컬 <캣츠> 내한공연', '연극 라이어 - 서울', '식스 더 뮤지컬 4차'에서 작품 이름을 읽는다. '뮤지컬 배우 ○○ 콘서트'는 작품이 아니다. */
export function guessWork(title) {
  const text = title.normalize('NFKC');
  const work = (name) => ({ category: /연극/.test(text) ? 'play' : 'musical', name: squeeze(name) });
  const head = WORK.exec(text);
  if (head) {
    const rest = text.slice(head[0].length);
    const end = rest.indexOf(CLOSE[rest[0]], 1);
    return work(end > 0 ? rest.slice(1, end) : rest.slice(1).replace(/\.\.$/, ''));
  }
  const bare = WORK_BARE.exec(text)?.[1] ?? THE_MUSICAL.exec(text)?.[0];
  return bare ? work(bare) : null;
}

// '극단 아올, 썸데이'나 '명연주시리즈: 손열음'처럼 공연 이름 앞에 붙는 극장, 극단, 시리즈
const HOST = /^[^,:]*(?:페스티벌|페스타|축제|예술의전당|아트센터|문화재단|극단|극장|창작산실|기념|기획공연)[^,:]*,\s*/;
const SERIES = /^[^,:]*(?:시리즈|기획공연)(?:\s+[IVX\d]+)?\s*[,:]\s*/;

/** KOPIS가 뮤지컬, 연극, 클래식으로 나눠 둔 공연의 이름. 제목에서 지역과 앞에 붙은 말을 뗀다. */
export function fieldName(title, field) {
  const text = squeeze(plain(title));
  if (field === 'classic') return eventName(text.replace(SERIES, ''));
  return text.replace(HOST, '').replace(LEAD, '').replace(/\s*내한\s?공연$/, '') || text;
}

/** 아는 아티스트가 없는 공연의 장르와 이름. visit과 festival은 KOPIS가 적어 둔 내한, 축제 표시다. 모르겠으면 null */
export function guessGenre(title, { visit = false, festival = false } = {}) {
  const work = guessWork(title);
  if (work) return work;
  const text = title.normalize('NFKC');
  const own = text.replace(/\swith\s.*$/i, ''); // '○○ 콘서트 with 오케스트라'는 오케스트라 공연이 아니다.
  for (const [category, key] of WORDS) {
    if (!key.test(own)) continue;
    const ensemble = key === ENSEMBLE && squeeze(key.exec(own)[0]).replace(LEAD, '');
    return { category, name: ensemble || eventName(own, key) };
  }
  if (VISIT.test(text)) return { category: 'world', name: visitorName(text) || eventName(text) };
  if (festival || (FESTIVAL.test(text) && !FAN_FEST.test(text))) return { category: 'festival', name: eventName(text, FESTIVAL) };
  if (visit) return { category: 'world', name: eventName(text) };
  return null;
}
