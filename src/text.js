// X 글자 수 규칙: 한글·한자·이모지는 2, 영문·숫자·기본 문장부호는 1, 링크는 길이와 관계없이 23.
export const X_LIMIT = 280;
const URL_WEIGHT = 23;
const NARROW = [[0, 4351], [8192, 8205], [8208, 8223], [8242, 8247]];
const LINK = /https?:\/\/[^\s]+/g;
const EMOJI = /\p{RGI_Emoji}/gv;

export function weight(text) {
  let total = 0;
  const rest = text
    .normalize('NFC')
    .replace(LINK, () => { total += URL_WEIGHT; return ''; })
    .replace(EMOJI, () => { total += 2; return ''; });
  for (const ch of rest) {
    const code = ch.codePointAt(0);
    total += NARROW.some(([a, b]) => code >= a && code <= b) ? 1 : 2;
  }
  return total;
}

// 'SOMETHING.LIVE'처럼 점 뒤에 영문이 붙으면 X가 링크로 바꾼다.
const DOMAIN_LIKE = /([\p{L}\p{N}])\.(?=[A-Za-z]{2,})/gu;

export function looksLikeUrl(text) {
  return /https?:\/\//i.test(text) || new RegExp(DOMAIN_LIKE.source, 'u').test(text);
}

/** 공연 제목이 뜻하지 않게 링크나 다른 계정 언급이 되지 않도록 띄어 쓴다. */
export function defuse(text) {
  return text.replace(DOMAIN_LIKE, '$1. ').replace(/[@＠](?=\w)/g, '@ ');
}

export function squeeze(text) {
  return (text ?? '').replace(/\s+/g, ' ').trim();
}

/** 같은 이름인지 견줄 때 쓰는 글자. 띄어쓰기, 기호, 대소문자를 뺀다. */
export const letters = (text) => text.normalize('NFKC').replace(/[^\p{L}\p{N}]/gu, '').toLowerCase();

export function decodeEntities(text) {
  const named = { lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', amp: '&' };
  return (text ?? '').replace(/&(#x[\da-f]+|#\d+|[a-z]+);/gi, (all, code) => {
    if (code[0] !== '#') return named[code.toLowerCase()] ?? all;
    const n = /^#x/i.test(code) ? parseInt(code.slice(2), 16) : Number(code.slice(1));
    return n > 0 && n <= 0x10ffff ? String.fromCodePoint(n) : all;
  });
}
