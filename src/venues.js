// 지역과 공연장 이름을 글에 쓰기 좋게 줄인다.
import { letters, squeeze } from './text.js';

const AREAS = { 전남광주통합특별시: '전남광주', 충청북도: '충북', 충청남도: '충남', 경상북도: '경북', 경상남도: '경남' };
export const shortArea = (area) => AREAS[area] ?? area.replace(/(특별시|광역시|특별자치시|특별자치도|도)$/, '');

export function tidyVenue(venue) {
  const name = squeeze(venue
    .replace(/\s*\([A-Z ]+\)/g, '')
    .replace(/^(\S+) \1(?= |$)/, '$1')
    .replace(/^KBS스포츠월드\s*\(아레나\)\s*/, '')
    .replace(/인스파이어 아레나$/, '인스파이어'));
  // '아르코 꿈밭극장 아르코꿈밭극장'처럼 띄어쓰기만 다르게 두 번 적힌 이름은 한 번만 쓴다.
  const words = name.split(' ');
  const again = words.findIndex((_, i) => i > 0 && letters(words.slice(0, i).join('')) === letters(words.slice(i).join('')));
  return again > 0 ? words.slice(0, again).join(' ') : name;
}

export function shortVenue(venue) {
  return squeeze(tidyVenue(venue)
    .replace(/\([^)]*\)/g, '')
    .replace(/^올림픽공원\s+(?=\S)/, '')
    .replace(/^네이버 아레나 앳 인스파이어/, '인스파이어 아레나')
    .replace(/대학교/, '대')
    .replace(/^((?:\S+\s)?\S*(?:문화회관|예술회관|예술의전당|아람누리|콘서트하우스|국립극장)|\S+아트센터)\s+\S.*$/, '$1')
    .replace(/\s*(핸드볼경기장|주경기장|제\d전시장|\[[^\]]+\])$/, ''));
}

/** '부산 벡스코 오디토리움'. 장소 이름에 지역이 들어 있으면 지역을 되풀이하지 않는다. */
export function whereIs({ area, venue }, gap = ' ') {
  const [region, place] = [shortArea(area), shortVenue(venue)];
  return region && !place.includes(region) ? `${region}${gap}${place}` : place;
}
