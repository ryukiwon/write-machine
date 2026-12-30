// 화면들이 함께 쓰는 것: 지금 상태, 요소 만들기, 날짜, 서버와 주고받기, 확인 창
export const $ = (selector, root = document) => root.querySelector(selector);
export const $$ = (selector, root = document) => [...root.querySelectorAll(selector)];
export const DAY = 86400000;
const WEEK = ['일', '월', '화', '수', '목', '금', '토'];
export const SAMPLE = '예시 공연이라 날짜가 실제와 달라요. KOPIS 키를 넣으면 진짜 일정으로 바뀌어요.';

/** 서버가 마지막으로 알려 준 상태(src/state.js) */
export let state = null;
let render = () => {};
export function onChange(run) { render = run; }

/* ---------- 요소 만들기 ---------- */

export function el(tag, props = {}, ...children) {
  const node = document.createElement(tag);
  for (const [key, value] of Object.entries(props ?? {})) {
    if (value === undefined || value === null || value === false) continue;
    if (key === 'on') for (const [type, run] of Object.entries(value)) node.addEventListener(type, run);
    else if (key === 'data') Object.assign(node.dataset, value);
    else if (key in node && key !== 'list') node[key] = value;
    else node.setAttribute(key, value === true ? '' : value);
  }
  node.append(...children.flat().filter((c) => c !== null && c !== undefined && c !== false));
  return node;
}

export function svg(tag, props = {}, ...children) {
  const node = document.createElementNS('http://www.w3.org/2000/svg', tag);
  for (const [key, value] of Object.entries(props)) node.setAttribute(key, value);
  node.append(...children.flat());
  return node;
}
export const icon = (name) => svg('svg', { 'aria-hidden': 'true' }, svg('use', { href: `#i-${name}` }));

/** 내용이 바뀐 곳만 다시 그려서, 펼친 글이나 입력하던 칸이 닫히지 않게 한다. */
export const painted = new Map();
export function paint(selector, key, build) {
  const mark = JSON.stringify(key);
  if (painted.get(selector) === mark) return;
  $(selector).replaceChildren(...[build()].flat().filter(Boolean));
  painted.set(selector, mark);
}

/** 1001 → '1,001' */
export const commas = (n) => n.toLocaleString('ko');
export const tag = (text, kind = '') => el('span', { className: `tag ${kind}` }, text);
export const setTag = (node, text, kind = '') => { node.className = `tag ${kind}`; node.textContent = text; };
export const outLink = (href, text) => el('a', { href, target: '_blank', rel: 'noopener' }, text);
/** 취소나 연기 소식은 뉴스에서 직접 확인한다. */
export const news = (words) => `https://search.naver.com/search.naver?where=news&query=${encodeURIComponent(words)}`;
export const kind = (category) => (category ? el('span', { className: 'kind', data: { category } }, state.categoryNames[category]) : null);
export const tile = (name, tone) => el('span', { className: 'tile', data: { tone } }, icon(name));
export const avatar = (name, category) => el('span', { className: 'avatar', 'aria-hidden': 'true', data: category ? { category } : {} }, [...name][0].toUpperCase());
export const person = (name, category, text = name) => el('span', { className: 'person' }, avatar(name ?? text, category), text);
export const segments = (items, current, pick) => items.map(([id, name, count]) => el('button', {
  type: 'button', 'aria-pressed': String(id === current), on: { click: () => pick(id) },
}, name, count !== undefined && el('b', {}, commas(count))));

/** 누르면 run(그 버튼)을 부르는 버튼 */
export const press = (text, run, props = {}) => el('button', { type: 'button', ...props, on: { click: (e) => run(e.currentTarget) } }, text);

export function table(heads, rows, empty = []) {
  if (!rows.length) return el('p', { className: 'empty' }, ...empty);
  return el('table', {},
    el('thead', {}, el('tr', {}, heads.map((h) => el('th', { scope: 'col' }, h)))),
    el('tbody', {}, rows.map((cells) => el('tr', {}, cells.map((c) => (c instanceof HTMLTableCellElement ? c : el('td', {}, c)))))));
}
export const tight = (...children) => el('td', { className: 'tight' }, ...children);

/* ---------- 날짜와 돈 ---------- */

export const today = () => state.now.slice(0, 10);
export const addDays = (ymd, n) => new Date(Date.parse(ymd) + n * DAY).toISOString().slice(0, 10);
export const monthDay = (ymd) => `${Number(ymd.slice(5, 7))}.${Number(ymd.slice(8, 10))}`;
export const shortDay = (ymd) => `${monthDay(ymd)}(${WEEK[new Date(ymd).getUTCDay()]})`;
/** 가까운 날은 오늘, 내일처럼 부른다. */
export function dayWord(ymd) {
  const gap = Math.round((Date.parse(ymd) - Date.parse(today())) / DAY);
  return { '-1': '어제', 0: '오늘', 1: '내일', 2: '모레' }[gap] ?? shortDay(ymd);
}
export const when = (stamp) => `${dayWord(stamp.slice(0, 10))} ${stamp.slice(11, 16)}`;
export const range = (a, b) => (a === b ? shortDay(a) : `${shortDay(a)}–${a.slice(0, 7) === b.slice(0, 7) ? shortDay(b).replace(/^\d+\./, '') : shortDay(b)}`);
export const kstStamp = (iso) => new Date(Date.parse(iso) + 9 * 3600000).toISOString().slice(0, 16).replace('T', ' ');
export const money = (n) => `$${n.toFixed(n < 1 ? 3 : 2)}`;

/* ---------- 계정 ---------- */

export const accountOf = (id) => state.accounts.find((a) => a.id === id);
const covered = () => new Set(state.accounts.filter((a) => !a.resting).flatMap((a) => a.categories));
/** 이 계정을 연결해 둔 곳들. except는 뺄 곳 */
export const placesOf = (account, except) => [['x', 'X'], ['threads', 'Threads']].filter(([id]) => account[id] && id !== except).map(([id, name]) => ({ name, user: `@${account[id].username}` }));
/** 'X와 Threads'. 연결한 곳이 없으면 빈 글자 */
export const placeNames = (account, except) => placesOf(account, except).map(({ name }) => name).join('와 ');
/** 'X @이름, Threads @이름' */
export const placeUsers = (account) => placesOf(account).map(({ name, user }) => `${name} ${user}`).join(', ');
/** 실제로 올리기 전에 알려 둘 것 */
export const liveNote = (account) => `${placeUsers(account)} 계정에 바로 공개돼요. ${!account.x ? '' : account.via === 'api' ? `X 요금이 많아도 ${money(state.cost.perPost)} 나가요.` : state.connections.local?.posting ?? ''}`;
/** 쉬지 않는 계정이 맡은 장르. 적힌 순서대로 */
export const activeGenres = () => { const mine = covered(); return Object.keys(state.categoryNames).filter((c) => mine.has(c)); };
/** 그 장르의 공연과 티켓 오픈 */
export const picked = (list) => { const mine = covered(); return list.filter((item) => mine.has(item.category)); };

/* ---------- 서버와 주고받기 ---------- */

let toastTimer;
export function toast(text) {
  const box = $('#toast');
  box.textContent = text;
  box.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => box.classList.remove('show'), 3200);
}

const strip = $('#offline');
const OFFLINE = strip.textContent;
/** 상태를 받지 못하는 까닭을 화면 위쪽에 알린다. */
function warn(text) {
  strip.textContent = text;
  strip.hidden = !text;
}

export async function call(path, body) {
  let response;
  try {
    response = await fetch(`/api/${path}`, body === undefined ? {} : {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
    });
  } catch {
    warn(OFFLINE);
    throw new Error('대시보드 서버와 연결이 끊겼어요.');
  }
  const data = await response.json();
  if (path === 'state') warn(response.ok ? '' : data.error);
  if (!response.ok) throw new Error(data.error);
  state = data;
  render();
  document.body.removeAttribute('data-loading');
  return data;
}

let timer;
export async function poll() {
  clearTimeout(timer);
  await call('state').catch(console.error);
  const busy = state && (state.collecting || state.connections.signIn.note || state.posts.some((p) => p.status === 'running') || !state.automation.known);
  timer = setTimeout(poll, busy ? 1500 : 15000);
}

/** 누른 버튼을 잠그고, 끝나면 알려 주고 서버의 답을 돌려준다. 오류는 가까운 오류 칸에 보여 준다. */
export const pressed = new Set();
export const labelOf = (button) => $('span', button) ?? button;
export async function act(button, path, body, done, errorBox) {
  const label = labelOf(button);
  const text = label.childElementCount ? '' : label.textContent;
  pressed.add(button);
  button.disabled = true;
  if (errorBox) errorBox.hidden = true;
  if (text) label.textContent = '잠시만요…';
  try {
    const data = await call(path, body);
    if (done) toast(typeof done === 'function' ? done(data) : done);
    poll();
    return data;
  } catch (error) {
    if (errorBox) { errorBox.textContent = error.message; errorBox.hidden = false; } else toast(error.message);
    return null;
  } finally {
    pressed.delete(button);
    button.disabled = false;
    if (text) label.textContent = text;
    if (state) render();
  }
}

export const copy = (text, done) => navigator.clipboard.writeText(text).then(() => toast(done), () => toast('복사하지 못했어요. 보이는 글자를 직접 복사해 주세요.'));

/** 되돌리기 어려운 일을 하기 전에 묻는다. */
export async function ask({ title, note, yes, content }) {
  const dialog = $('#confirm');
  $('#confirm-title').textContent = title;
  $('#confirm-note').textContent = note;
  $('#confirm-ok').textContent = yes;
  $('#confirm-post').replaceChildren(content ?? '');
  $('#confirm-post').hidden = !content;
  dialog.returnValue = 'cancel';
  dialog.showModal();
  await new Promise((resolve) => dialog.addEventListener('close', resolve, { once: true }));
  return dialog.returnValue === 'ok';
}

/** 빈칸을 확인하고 보낸다. read가 form에서 보낼 것을 읽는다. */
export function onSubmit(form, path, read, done, after) {
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    const empty = $$('input[required]', form).find((input) => !input.value.trim());
    for (const input of $$('input', form)) input.removeAttribute('aria-invalid');
    const errorBox = $('.error', form);
    if (empty) {
      empty.setAttribute('aria-invalid', 'true');
      empty.focus();
      errorBox.textContent = '비어 있는 칸을 채워 주세요.';
      errorBox.hidden = false;
      return;
    }
    const answer = await act($('button.primary', form), path, read(form), done, errorBox);
    if (answer) after?.(form, answer);
  });
}

/* ---------- 올라갈 모습 ---------- */

/** 글과 함께 올라가는 그림. 올린 글은 그려 둔 파일을, 앞으로 올릴 글은 지금 소식으로 그린 모습을 보여 준다. 누르면 제 크기로 열린다. */
const pictureOf = ({ picture, card }) => (picture || card) && el('a', { className: 'picture', href: picture?.src ?? card, target: '_blank', rel: 'noopener', ariaLabel: '함께 올라가는 그림 크게 보기' },
  picture ? el('img', { loading: 'lazy', alt: picture.alt, src: picture.src }) : el('iframe', { loading: 'lazy', title: '함께 올라가는 그림', tabIndex: -1, src: card }));

/** empty는 댓글이 없을 때 보여 줄 말. null이면 아무 말도 하지 않는다. */
export function thread({ main, mainWeight, reply, replyWeight, fixes = [], picture, card }, account, empty = ['맞는 상품 링크가 없어서 댓글 없이 올라가요. ', el('a', { href: '#products' }, '상품 링크 넣기')]) {
  const name = account?.x?.name ?? account?.threads?.name ?? account?.name ?? '지운 계정';
  const part = (label, text, count, more) => el('div', { className: 'post' }, avatar(name), el('div', {},
    el('header', {}, el('strong', {}, name), el('span', {}, count ? `${label} ${count}/280` : label)),
    el('p', { className: 'post-text' }, text), more));
  return el('div', { className: 'thread' },
    part('본문', main, mainWeight, pictureOf({ picture, card })),
    reply && part('댓글', reply, replyWeight),
    fixes.map(({ text, at, sent, late, error }) => part(sent ? `바뀐 일정 댓글 ${when(at)}` : late ? '제때 달지 못한 댓글' : error ? '댓글을 달지 못해서 다시 달 예정' : '곧 달 댓글', text)),
    !reply && empty && el('div', { className: 'post' }, el('p', { className: 'no-reply' }, ...empty)));
}
