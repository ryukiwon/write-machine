// 공연예술통합전산망(KOPIS) 공식 API. 응답은 XML이고, 한 번에 31일·100건까지만 받을 수 있다.
import { RemoteError, requestText, wait } from '../http.js';
import { decodeEntities, squeeze } from '../text.js';
import { addDays, toYmd } from '../time.js';

const BASE = 'https://kopis.or.kr/openApi/restful';
/** 받아 오는 분야와 KOPIS의 장르 코드 */
export const FIELDS = { music: 'CCCD', musical: 'GGGA', play: 'AAAA', classic: 'CCCA' };
const WINDOW_DAYS = 31;
const ROWS = 100;
/** 요청이 몰리면 KOPIS가 잠깐 막는다. 1~2분이면 풀려서, 조금씩 더 오래 기다렸다가 다시 묻는다. */
const BLOCKED = /Request Blocked/i;
const BLOCKED_PAUSES = [5, 20, 60].map((s) => s * 1000);

const ERRORS = {
  '01': 'KOPIS가 요청을 알아보지 못했어요. 메일로 받은 키를 그대로 넣었는지 확인해 주세요.',
  '02': 'KOPIS에 등록되지 않은 키예요. 메일로 받은 키를 그대로 넣었는지 확인해 주세요.',
  '03': 'KOPIS에 잠깐 문제가 생겼어요. 잠시 뒤 다시 해 주세요.',
};

function tag(xml, name) {
  const found = new RegExp(`<${name}>([\\s\\S]*?)</${name}>`).exec(xml);
  if (!found) return '';
  return squeeze(decodeEntities(found[1].replace(/^\s*<!\[CDATA\[([\s\S]*?)\]\]>\s*$/, '$1')));
}

function blocks(xml, name) {
  return [...xml.matchAll(new RegExp(`<${name}>([\\s\\S]*?)</${name}>`, 'g'))].map((m) => m[1]);
}

export function parseRows(xml) {
  if (!/<(dbs|boxofs)[\s/>]/.test(xml)) {
    throw new RemoteError('KOPIS가 알아볼 수 없는 답을 보냈어요.', { retry: true, detail: xml.slice(0, 300) });
  }
  const code = tag(xml, 'returncode');
  if (code && code !== '00') {
    if (code === '04') return [];
    throw new RemoteError(ERRORS[code] ?? `KOPIS 오류: ${tag(xml, 'errmsg') || code}`, { retry: code === '03', detail: code });
  }
  return [...blocks(xml, 'db'), ...blocks(xml, 'boxof')];
}

/** '올림픽공원 (KSPO DOME (체조경기장))' 같은 '시설 (공연장)' 표기를 짧은 이름 하나로 만든다. */
export function venueName(raw) {
  let text = squeeze(raw);
  for (let before = ''; before !== text;) {
    before = text;
    text = squeeze(text.replace(/\s*\(\s*구[.\s][^()]*\)/g, ''));
  }
  text = text.replace(/\s+\)/g, ')');
  let depth = 0;
  let split = -1;
  if (text.endsWith(')')) {
    for (let i = text.length - 1; i >= 0; i -= 1) {
      if (text[i] === ')') depth += 1;
      if (text[i] === '(') depth -= 1;
      if (depth === 0) { split = i; break; }
    }
  }
  if (split <= 0 || text[split - 1] !== ' ') return text;
  const place = text.slice(0, split).trim();
  const hall = text.slice(split + 1, -1).trim();
  if (!hall || place.includes(hall)) return place;
  if (hall.includes(place)) return hall;
  return `${place} ${hall}`;
}

export function parseListRow(xml) {
  return {
    id: tag(xml, 'mt20id'),
    title: tag(xml, 'prfnm'),
    start: toYmd(tag(xml, 'prfpdfrom')),
    end: toYmd(tag(xml, 'prfpdto')),
    venue: venueName(tag(xml, 'fcltynm')),
    area: tag(xml, 'area'),
    openRun: tag(xml, 'openrun') === 'Y',
  };
}

/** 주최, 주관, 기획, 제작. 한 회사가 여러 칸에 되풀이되어서 한 번씩만 적는다. */
const FIRMS = ['entrpsnmH', 'entrpsnmS', 'entrpsnmA', 'entrpsnmP', 'entrpsnm'];
const firmsOf = (xml) => [...new Set(FIRMS.flatMap((name) => tag(xml, name).split(/,\s*/)).filter(Boolean))].join(', ');

export function parseDetailRow(xml) {
  return {
    ...parseListRow(xml),
    times: tag(xml, 'dtguidance'),
    cast: tag(xml, 'prfcast'),
    organizer: firmsOf(xml),
    visit: tag(xml, 'visit') === 'Y',
    festival: tag(xml, 'festival') === 'Y',
    registered: tag(xml, 'frstregdt').slice(0, 16) || null, // KOPIS에 처음 오른 때. '2026-12-28 16:39'
    booking: blocks(xml, 'relate').map((r) => ({ name: tag(r, 'relatenm'), url: tag(r, 'relateurl') })).filter((b) => b.name),
  };
}

export function parseRankRow(xml) {
  const [start, end] = tag(xml, 'prfpd').split('~').map(toYmd);
  return { id: tag(xml, 'mt20id'), rank: Number(tag(xml, 'rnum')), title: tag(xml, 'prfnm'), area: tag(xml, 'area'), start, end: end ?? start };
}

const compact = (ymd) => ymd.replaceAll('-', '');

async function call(path, params, key) {
  const url = `${BASE}${path}?${new URLSearchParams({ service: key, ...params })}`;
  for (let tries = 0; ; tries += 1) {
    try {
      return parseRows(await requestText(url, { label: 'KOPIS' }));
    } catch (error) {
      if (!BLOCKED.test(error.detail)) throw error;
      if (tries === BLOCKED_PAUSES.length) throw new RemoteError('KOPIS가 요청을 막고 있어요. 나중에 다시 받아요.', { retry: true, status: error.status, detail: error.detail, code: 'blocked' });
      await wait(BLOCKED_PAUSES[tries]);
    }
  }
}

/** 오늘부터 days일 안에 열리는 한 분야의 공연 목록. kids면 어린이 공연만, after가 있으면 그날부터 등록하거나 고친 것만 */
export async function listShows(key, field, today, days, { kids = false, after = null, pause = 200 } = {}) {
  const only = { shcate: FIELDS[field], ...(kids && { kidstate: 'Y' }), ...(after && { afterdate: compact(after) }) };
  const found = new Map();
  for (let offset = 0; offset < days; offset += WINDOW_DAYS) {
    const from = addDays(today, offset);
    const to = addDays(today, Math.min(offset + WINDOW_DAYS, days) - 1);
    for (let page = 1; ; page += 1) {
      const rows = await call('/pblprfr', { stdate: compact(from), eddate: compact(to), cpage: page, rows: ROWS, ...only }, key);
      for (const row of rows.map(parseListRow)) if (row.id && row.start && row.end) found.set(row.id, row);
      await wait(pause);
      if (rows.length < ROWS) break;
    }
  }
  return [...found.values()];
}

/** 어제까지 한 주 동안 많이 예매된 공연. 1위부터 50위까지 */
export async function listRanks(key, field, today) {
  const rows = await call('/boxoffice', { stdate: compact(addDays(today, -7)), eddate: compact(addDays(today, -1)), catecode: FIELDS[field] }, key);
  return rows.map(parseRankRow).filter((r) => r.id && r.rank).sort((a, b) => a.rank - b.rank);
}

/** 공연 하나의 자세한 정보. KOPIS에서 사라진 공연이면 null */
export async function getShow(key, id) {
  const [row] = await call(`/pblprfr/${encodeURIComponent(id)}`, {}, key);
  return row ? parseDetailRow(row) : null;
}

export async function checkKey(key, today) {
  const rows = await call('/pblprfr', { stdate: compact(today), eddate: compact(addDays(today, 7)), cpage: 1, rows: 5, shcate: FIELDS.music }, key);
  return rows.length;
}
