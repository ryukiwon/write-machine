// 업로드 예정. 앞으로 두 주 동안 어느 계정에 어느 글이 올라갈지 보여 주고, 사람이 미리 바꾼 것을 저장한다.
import { getAccount, loadAccounts, rulesOf } from './accounts.js';
import { loadArtists } from './artists.js';
import { canDraw, cardOf } from './card.js';
import { clip, composeReply, writeMain } from './compose.js';
import { getSettings } from './db.js';
import { need } from './errors.js';
import { clearPin, getPin, hide, setPin } from './pins.js';
import { planAhead } from './plan.js';
import { pickLinks } from './products.js';
import { turnOf } from './remarks.js';
import { missedSlots } from './schedule.js';
import { X_LIMIT, looksLikeUrl, weight } from './text.js';
import { addDays, fromKst, stamp } from './time.js';
import { factsOf, isDated, listTopics, makeTopic, pickTopic, readTopicData } from './topics.js';

const DAYS = 14;
const CHANGED = '그사이 예정이 바뀌었어요. 다시 확인하고 골라 주세요.';

/** 글을 쓰는 데 드는 것. talk는 소개와 덕담을 붙이는지, pictures는 그림을 함께 올리는지 */
function writingOf(db) {
  const { talk, pictures } = getSettings(db);
  return { artists: new Map(loadArtists(db).map((a) => [a.name, a])), talk, pictures };
}

/** 글감 하나가 이 계정에서 어떻게 보일지. 상품 링크가 있으면 댓글까지. slot은 채우는 자리이고 at은 올리는 때다. card는 함께 올릴 그림을 보여 주는 주소 */
function look(db, { artists, talk, pictures }, { account, at, slot = at, topic, text = null }) {
  const reply = topic.kind === 'text' ? null : composeReply(pickLinks(db, topic.artist, account));
  const main = writeMain({ topic, text }, { artist: artists.get(topic.artist), today: at.slice(0, 10), ads: Boolean(reply), turn: talk ? turnOf(account, slot) : null });
  return {
    key: topic.topic, kind: topic.kind, items: topic.items, headline: topic.headline, reason: topic.reason, category: topic.category, artist: topic.artist,
    sample: topic.shows.some((s) => s.sample), main, mainWeight: weight(main), reply: reply?.text ?? null, replyWeight: reply ? weight(reply.text) : 0,
    card: pictures && canDraw(topic.kind) ? `/card?${new URLSearchParams({ account, at, kind: topic.kind, items: JSON.stringify(topic.items) })}` : null,
  };
}

/**
 * 쉬지 않는 계정들의 앞으로의 글. clock은 Windows에 맡긴 시각들(schedule.js의 registered)이고, 자동 게시가 꺼져 있으면 null이다.
 * entries는 plan.js가 돌려준 것에 보일 글(post)을 더한 것이다. 알릴 것이 없으면 post가 null이다.
 * how는 사람이 정한 것: 'topic'(글감) | 'edited'(고친 문구) | 'text'(직접 쓴 글) | 'rest'(쉬기) | null. pinned는 정해 둔 것이 남아 있는지
 * missed는 계정마다 제때 못 올려서 이어 올릴 시각들
 */
export function readUpcoming(db, { now = new Date(), clock = null } = {}) {
  const { makeUp } = getSettings(db);
  const rules = loadAccounts(db).filter((a) => !a.resting).map((a) => rulesOf(db, a));
  const missed = Object.fromEntries(rules.map((r) => [r.id, makeUp && clock ? missedSlots(db, r, now) : []]));
  const lines = readTopicData(db, rules).map((data) => ({ data, missed: missed[data.rules.id] }));
  const pins = new Map(lines.flatMap(({ data }) => data.pins.map((pin) => [`${data.rules.id} ${pin.slot}`, pin])));
  const writing = writingOf(db);
  const entries = planAhead(lines, { days: DAYS, now, checks: clock?.checks }).map(({ topic, text, by, ...entry }) => {
    const pin = pins.get(`${entry.account} ${entry.slot}`);
    const how = by === 'rule' ? null : ['text', 'rest'].includes(pin.kind) ? pin.kind : text ? 'edited' : 'topic';
    return { ...entry, how, pinned: Boolean(pin), post: topic && look(db, writing, { ...entry, topic, text }) };
  });
  return { entries, missed };
}

/** 지금 바로 올리면 나갈 글. 알릴 것이 없으면 null */
export function postNow(db, account, now = new Date()) {
  const topic = pickTopic(readTopicData(db, [rulesOf(db, getAccount(db, account))])[0], now);
  return topic && look(db, writingOf(db), { account, at: stamp(now), topic });
}

/** look이 알려 준 주소로 보여 줄 그림의 내용 */
export function cardAt(db, { account, at, kind, items }) {
  const found = getAccount(db, Number(account));
  need(found && canDraw(kind), CHANGED);
  const [data] = readTopicData(db, [rulesOf(db, found)]);
  const topic = makeTopic(data, { kind, items: JSON.parse(items) }, fromKst(at));
  need(topic, CHANGED);
  return cardOf(topic, { today: at.slice(0, 10), tone: found.categories[0] });
}

/* ---------- 미리 정하기 ---------- */

/** 이 계정의 앞으로의 게시 시각인지 확인하고, 글을 고를 자료를 읽는다. */
function openSlot(db, account, slot, now) {
  const found = getAccount(db, account);
  need(found, '계정을 찾지 못했어요.');
  need(!found.resting, '쉬는 계정이에요. 설정에서 다시 켠 뒤에 정해 주세요.');
  const [day, time] = String(slot).split(' ');
  const ahead = slot > stamp(now) && day < addDays(stamp(now).slice(0, 10), DAYS);
  need(found.times.includes(time) && ahead, '이 시각의 글은 바꿀 수 없어요. 화면을 새로 고친 뒤 다시 골라 주세요.');
  const [data] = readTopicData(db, [rulesOf(db, found)]);
  return { data, at: fromKst(slot) };
}

/** 지금 이 시각에 올라가기로 한 글. key는 사람이 보고 있던 글이고, 그사이 바뀌었으면 알린다. */
function plannedPost(db, { account, slot, key }, { now, clock }) {
  const entry = readUpcoming(db, { now, clock }).entries.find((e) => e.account === account && e.slot === slot);
  need(entry?.post?.key === key, CHANGED);
  return entry.post;
}

const pinOf = ({ kind, items, headline }) => ({ kind, items, headline });

/** 이 시각에 고를 수 있는 글을 모두, 규칙이 고르는 순서대로. planned는 지금 그 글이 올라가기로 한 시각 */
export function topicChoices(db, { account, slot }, { now = new Date(), clock } = {}) {
  const { data, at } = openSlot(db, account, slot, now);
  const writing = writingOf(db);
  const mine = readUpcoming(db, { now, clock }).entries.filter((e) => e.account === account && e.post);
  const plannedAt = new Map(mine.flatMap((e) => e.post.items.map((item) => [item, e.at])));
  return listTopics(data, at).map((topic) => ({ ...look(db, writing, { account, at: slot, topic }), planned: plannedAt.get(topic.items[0]) ?? null }));
}

/** 이 시각에 올릴 글을 고른다. */
export function chooseFor(db, { account, slot, kind, items }, { now = new Date() } = {}) {
  const { data, at } = openSlot(db, account, slot, now);
  const topic = makeTopic(data, { kind, items }, at);
  need(topic, '그 시각에는 이미 지난 소식이라 올릴 수 없어요.');
  setPin(db, account, slot, pinOf(topic), now);
}

function checkText(text) {
  const clean = String(text ?? '').replace(/\r/g, '').trim();
  need(clean, '글을 적어 주세요.');
  const over = weight(clean) - X_LIMIT;
  need(over <= 0, `글이 ${over}자 넘쳐요. 한글은 한 글자를 2자로 세요.`);
  need(!looksLikeUrl(clean), '본문에는 링크를 넣지 않아요. 주소처럼 보이는 글자는 띄어 써 주세요.');
  return clean;
}

/** 이 시각에 올라갈 글의 문구를 고친다. */
export function editFor(db, { account, slot, key, text }, { now = new Date(), clock } = {}) {
  const { data, at } = openSlot(db, account, slot, now);
  const clean = checkText(text);
  const topic = makeTopic(data, plannedPost(db, { account, slot, key }, { now, clock }), at);
  need(topic, CHANGED);
  setPin(db, account, slot, { ...pinOf(topic), text: clean, facts: factsOf(topic) }, now);
}

/** 글감 없이 처음부터 직접 쓴 글을 올린다. */
export function writeFor(db, { account, slot, text }, { now = new Date() } = {}) {
  openSlot(db, account, slot, now);
  const clean = checkText(text);
  setPin(db, account, slot, { kind: 'text', headline: clip(clean.split('\n')[0], 60), text: clean }, now);
}

export function restAt(db, { account, slot }, { now = new Date() } = {}) {
  openSlot(db, account, slot, now);
  setPin(db, account, slot, { kind: 'rest' }, now);
}

/** 정해 둔 것을 지우고 규칙대로 고르게 한다. */
export const backToRule = (db, { account, slot }) => clearPin(db, account, slot);

/**
 * 이 글을 다른 시각으로 옮긴다. 그 시각에 사람이 정해 둔 것이 있으면 서로 바꾸고, 없으면 원래 시각은 규칙대로 다시 고른다.
 * 'D-3'처럼 날짜가 바뀌면 틀리는 말이 든 문구는 빼고 글감만 옮긴다. 그랬으면 dropped가 참이다.
 */
export function moveTo(db, { account, slot, key, to }, { now = new Date(), clock } = {}) {
  need(to !== slot, '지금과 다른 시각을 골라 주세요.');
  const [from, target] = [slot, to].map((s) => openSlot(db, account, s, now));
  const post = plannedPost(db, { account, slot, key }, { now, clock });
  const [mine, theirs] = [getPin(db, account, slot) ?? pinOf(post), getPin(db, account, to)];
  const fit = (pin, { data, at }, trouble) => {
    if (['text', 'rest'].includes(pin.kind)) return pin;
    need(makeTopic(data, pin, at), trouble);
    return pin.text && isDated(pin.text) && slot.slice(0, 10) !== to.slice(0, 10) ? pinOf(pin) : pin;
  };
  const moved = fit(mine, target, '그때는 이미 지난 소식이라 옮길 수 없어요.');
  const swapped = theirs && fit(theirs, from, '옮길 시각에 정해 둔 글을 이 시각에는 올릴 수 없어서 서로 바꾸지 못했어요.');
  clearPin(db, account, slot);
  setPin(db, account, to, moved, now);
  if (swapped) setPin(db, account, slot, swapped, now);
  return { dropped: moved !== mine || swapped !== theirs };
}

/** 이 글에 든 소식을 앞으로 올리지 않는다. 직접 쓴 글은 지우기만 한다. */
export function hideAt(db, { account, slot, key }, { now = new Date(), clock } = {}) {
  const post = plannedPost(db, { account, slot, key }, { now, clock });
  if (post.kind !== 'text') hide(db, account, post, now);
  clearPin(db, account, slot);
}
