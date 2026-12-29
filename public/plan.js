// 업로드 예정: 어느 계정에 어느 글이 언제 올라가는지 보고, 미리 바꾼다.
import { X_LIMIT, weight } from './text.js';
import { $, SAMPLE, accountOf, act, ask, dayWord, el, news, outLink, paint, press, segments, shortDay, state, table, tag, thread, tight, today, when } from './ui.js';

const DAYS_SHOWN = 7;
const HOW = { topic: '직접 고른 글', edited: '고친 문구', text: '직접 쓴 글', rest: '쉬기' };
const EXTRA = { missed: '못 올린 글 대신', extra: '더 올리는 글' };

let account = null; // 이 계정만 본다. null이면 모두
let showAll = false; // 처음에는 일주일만 보여 준다.
let selected = null;
let task = null; // 고르거나 쓰는 중인 일: { kind: 'choose', options } | { kind: 'edit' | 'write', typed: 고친 것이 있는지 } | { kind: 'move' }
const wide = matchMedia('(min-width: 1241px)');
const detail = $('#plan-detail');

const keyOf = (entry) => `${entry.account} ${entry.slot}`;
const placeOf = ({ account: id, slot }) => ({ account: id, slot });
const nameOf = ({ post, how }) => post?.headline ?? (how === 'rest' ? '쉬어요' : '아직 알릴 소식이 없어요');
/** 이 글이 올라가는 까닭. 직접 쓴 글은 옆에 붙는 표시로 충분하다. */
const whyOf = ({ post, how }) => (how === 'text' ? '' : post?.reason ?? (how === 'rest' ? '쉬기로 정해 둔 시각이에요' : '새 소식이 들어오면 저절로 채워져요'));

/** 주소의 #plan/계정번호가 거르는 계정이다. */
export function showAccount(id) {
  const next = accountOf(Number(id))?.id ?? null;
  if (next === account) return;
  account = next;
  task = null;
  renderPlan();
}

/** 쓰던 글이 있으면 버려도 되는지 먼저 묻는다. */
const mayLeave = async () => !task?.typed || ask({ title: '쓰던 글을 버릴까요?', note: '저장하지 않은 글은 사라져요.', yes: '버리기' });

async function pick(key) {
  if (!await mayLeave()) return;
  // 좁은 화면에서는 줄 아래에 펼치므로, 다시 누르면 접는다.
  selected = key === selected && !wide.matches ? null : key;
  task = null;
  renderPlan();
}

const row = (entry) => el('li', {}, el('button', {
  type: 'button', className: 'slot', 'aria-expanded': String(keyOf(entry) === selected), 'aria-controls': 'plan-detail', data: { key: keyOf(entry) }, on: { click: () => pick(keyOf(entry)) },
},
el('time', { dateTime: entry.at.replace(' ', 'T') }, entry.at.slice(11)),
account === null && el('span', { className: 'who' }, accountOf(entry.account).name),
el('span', { className: entry.post ? 'what' : 'what none' }, el('strong', {}, nameOf(entry)), whyOf(entry) && el('small', {}, whyOf(entry))),
entry.how ? tag(HOW[entry.how], 'line') : EXTRA[entry.why] && el('span', { className: 'word' }, EXTRA[entry.why])));

export function renderPlan() {
  const { plan, accounts, hidden, automation } = state;
  const posts = plan.filter((e) => e.post);
  const active = accounts.filter((a) => !a.resting);
  $('#plan-sub').textContent = `앞으로 2주 동안 계정 ${active.length}개에 글 ${posts.length}개가 올라가요. 자동으로 고른 글은 새 소식이 들어오면 바뀔 수 있어요.`;
  $('#plan-off').hidden = automation.on || !automation.known;

  const filters = [[null, '모든 계정', posts.length], ...active.map((a) => [a.id, a.name, posts.filter((e) => e.account === a.id).length])];
  paint('#plan-filter', [filters, account], () => segments(filters, account, async (id) => { if (await mayLeave()) location.hash = id ? `#plan/${id}` : '#plan'; }));
  $('#hidden-box').hidden = !hidden.length;
  $('#hidden-count').textContent = hidden.length;
  paint('#hidden-list', [hidden, accounts.map((a) => a.name)], () => table(['글', '계정', ''], hidden.map((h) => [
    h.headline, tight(accountOf(h.account).name),
    tight(press('되돌리기', (button) => act(button, 'plan/unhide', { id: h.id }, '다시 올릴 수 있게 했어요.'), { ariaLabel: `${h.headline} 되돌리기` })),
  ])));
  if (task) return; // 고르거나 쓰는 동안에는 하던 일을 지우지 않는다.

  const mine = $('#plan-mine').checked;
  const found = plan.filter((e) => (account === null || e.account === account) && (!mine || e.pinned));
  const days = [...Map.groupBy(found, (e) => e.at.slice(0, 10))];
  const isPicked = (e) => keyOf(e) === selected;
  const later = days.slice(DAYS_SHOWN).some(([, entries]) => entries.some(isPicked)); // 고른 글이 뒤쪽에 있으면 그것까지 보여 준다.
  const shown = showAll || mine || later ? days : days.slice(0, DAYS_SHOWN);
  const visible = shown.flatMap(([, entries]) => entries);
  if (!visible.some(isPicked)) selected = wide.matches && visible.length ? keyOf(visible[0]) : null;

  paint('#plan-list', [shown, selected, account, today(), wide.matches], () => (visible.length ? [
    ...shown.map(([day, entries]) => el('section', { className: 'day' },
      el('h2', {}, dayWord(day), dayWord(day) !== shortDay(day) && el('span', {}, shortDay(day)), el('small', {}, `글 ${entries.filter((e) => e.post).length}개`)),
      el('ol', {}, entries.map(row)))),
    shown.length < days.length && el('div', { className: 'more' }, press(`다음 ${days.length - shown.length}일 더 보기`, () => { showAll = true; renderPlan(); })),
  ] : el('p', { className: 'empty' }, ...(mine ? [el('strong', {}, '직접 정한 글이 없어요'), '글을 골라 바꾸거나 직접 쓰면 여기에 모여요.'] : [el('strong', {}, '앞으로 올릴 글이 없어요'), '일정을 새로 받거나 설정에서 계정의 장르를 더 골라 주세요.']))));
  renderDetail(visible.find(isPicked));
}

/* ---------- 고른 글 하나 ---------- */

function renderDetail(entry) {
  detail.hidden = !entry;
  // 넓은 화면에서는 옆 칸에, 좁은 화면에서는 고른 줄 바로 아래에 보여 준다.
  const home = wide.matches || !entry ? $('#plan-side') : $('#plan-list .slot[aria-expanded=true]').parentElement;
  if (detail.parentElement !== home) home.append(detail);
  if (!entry) return;
  paint('#plan-detail', [entry, accountOf(entry.account), task?.kind, today()], () => {
    const { post, how, why, note } = entry;
    const work = { choose: chooser, edit: writer, write: writer, move: mover }[task?.kind];
    return [
      el('div', { className: 'card-head' }, el('div', {},
        el('h2', { tabIndex: -1 }, nameOf(entry)),
        el('p', {}, `${when(entry.at)} · ${accountOf(entry.account).name}`),
        whyOf(entry) && el('p', {}, whyOf(entry))),
      how && tag(HOW[how], 'line')),
      why !== 'time' && el('p', { className: 'hint' }, why === 'missed' ? '제때 못 올린 글을 이어서 올리는 자리예요. 올릴 때의 소식에 맞춰 다시 골라요.' : '정해진 시각 말고 더 올리는 글이에요. 올릴 때의 소식에 맞춰 다시 골라요.'),
      note && el('p', { className: 'hint warn' }, note),
      work ? work(entry) : [
        post && thread(post, accountOf(entry.account), post.kind === 'text' ? ['직접 쓴 글에는 상품 댓글을 달지 않아요.'] : undefined),
        post?.sample && el('p', { className: 'hint' }, SAMPLE),
        actions(entry),
      ],
    ].flat();
  });
}

/** 무엇을 빼는지 버튼에 적는다. 모음 글을 빼면 거기 든 공연이 모두 빠진다. */
function hideLabel({ kind, items }) {
  if (['show', 'again', 'list', 'small'].includes(kind)) return items.length > 1 ? `이 공연 ${items.length}건 올리지 않기` : '이 공연은 올리지 않기';
  return kind === 'open' ? '이 티켓은 올리지 않기' : '이 글은 올리지 않기';
}

/** 서버에 바꾼 것을 보내고, 하던 일을 마친다. */
async function change(button, path, entry, more, done, errorBox) {
  const answer = await act(button, `plan/${path}`, { ...placeOf(entry), key: entry.post?.key, ...more }, done, errorBox);
  if (!answer) return;
  if (path === 'move') selected = `${entry.account} ${more.to}`;
  stop();
  if (path === 'move') $('#plan-list .slot[aria-expanded=true]')?.scrollIntoView({ block: 'center' });
}

function begin(kind, more) {
  task = { kind, ...more };
  renderDetail(state.plan.find((e) => keyOf(e) === selected));
  $('input, textarea, select', detail)?.focus();
}
function stop() {
  task = null;
  renderPlan();
  $('h2', detail)?.focus();
}

function actions(entry) {
  const { post, how, why, pinned } = entry;
  const own = post?.kind === 'text';
  const choose = async (button) => {
    const answer = await act(button, 'plan/options', placeOf(entry));
    if (answer) begin('choose', { options: answer.options });
  };
  return el('div', { className: 'actions' }, why === 'time' && [
    press(post ? '글 바꾸기' : '글 고르기', choose),
    post && press('문구 고치기', () => begin(own ? 'write' : 'edit')),
    !own && press('직접 쓰기', () => begin('write')),
    post && press('다른 때로 옮기기', () => begin('move')),
    how !== 'rest' && press('이 시각은 쉬기', (button) => change(button, 'rest', entry, {}, '이 시각은 쉬어요.')),
  ].filter(Boolean),
  post && !own && press(hideLabel(post), (button) => change(button, 'hide', entry, {}, '앞으로 올리지 않아요. 위쪽 목록에서 되돌릴 수 있어요.')),
  pinned && press('자동으로 되돌리기', (button) => change(button, 'clear', entry, {}, '규칙대로 다시 골랐어요.')),
  post?.artist && outLink(news(`${post.artist} 공연 취소`), '취소 소식 찾아보기'));
}

const cancel = () => press('취소', stop);
const trouble = () => el('p', { className: 'error', role: 'alert', hidden: true });

function chooser(entry) {
  const others = task.options.filter((o) => o.key !== entry.post?.key);
  const list = el('ol', { className: 'choices' });
  const errorBox = trouble();
  const fill = (words) => {
    const found = others.filter((o) => [o.headline, o.artist, o.main].some((text) => text?.toLowerCase().includes(words)));
    list.replaceChildren(...(found.length ? found.map((option) => el('li', {}, el('button', {
      type: 'button',
      on: { click: (e) => change(e.currentTarget, 'choose', entry, { kind: option.kind, items: option.items }, `${when(entry.at)}에 올릴 글을 바꿨어요.`, errorBox) },
    }, el('strong', {}, option.headline), el('small', {}, [option.reason, option.planned && `${when(option.planned)}에 올릴 예정`].filter(Boolean).join(' · ')))))
      : [el('li', { className: 'empty' }, words ? '맞는 글이 없어요. 다른 이름으로 찾아 보세요.' : '이 시각에 바꿔 올릴 만한 글이 없어요.')]));
  };
  fill('');
  return el('div', { className: 'form' },
    el('label', { className: 'field' }, '바꿔 올릴 글', el('input', { type: 'search', placeholder: '아티스트나 공연 이름으로 찾기', autocomplete: 'off', on: { input: (e) => fill(e.target.value.trim().toLowerCase()) } })),
    errorBox, list, el('div', { className: 'form-foot' }, cancel()));
}

function writer(entry) {
  const own = task.kind === 'write';
  const before = own && entry.post?.kind !== 'text' ? '' : entry.post.main;
  const count = el('output');
  const save = el('button', { className: 'primary' }, '저장');
  const text = el('textarea', { value: before, rows: 13, spellcheck: false, on: { input: () => { task.typed = true; measure(); } } });
  const errorBox = trouble();
  const measure = () => {
    const n = weight(text.value.trim());
    count.textContent = n > X_LIMIT ? `${n - X_LIMIT}자 넘침` : `${n}/${X_LIMIT}`;
    count.className = n > X_LIMIT ? 'bad' : '';
    save.disabled = !n || n > X_LIMIT;
  };
  measure();
  return el('form', {
    className: 'form', on: { submit: (e) => { e.preventDefault(); change(save, task.kind, entry, { text: text.value }, own ? '직접 쓴 글을 넣었어요.' : '문구를 저장했어요.', errorBox); } },
  },
  el('label', { className: 'field' }, own ? '올릴 글' : '고칠 문구', count, text),
  el('p', { className: 'hint' }, own ? '직접 쓴 글에는 상품 댓글을 달지 않아요. 한글은 한 글자를 2자로 세요.' : '올리기 전에 공연 날짜나 장소가 바뀌면, 틀린 내용이 나가지 않도록 고친 문구 대신 새로 써요. 한글은 한 글자를 2자로 세요.'),
  errorBox, el('div', { className: 'form-foot' }, cancel(), save));
}

function mover(entry) {
  const slots = state.plan.filter((e) => e.account === entry.account && e.why === 'time' && e.slot !== entry.slot);
  const to = el('select', {}, slots.map((e) => el('option', { value: e.slot }, `${shortDay(e.at.slice(0, 10))} ${e.at.slice(11)} · ${nameOf(e)}${e.pinned ? ' (서로 바꿔요)' : ''}`)));
  const save = el('button', { className: 'primary' }, '옮기기');
  const errorBox = trouble();
  const done = ({ moved }) => (moved.dropped ? '글을 옮겼어요. 날짜가 들어간 문구라서 새로 썼어요.' : '글을 옮겼어요.');
  return el('form', { className: 'form', on: { submit: (e) => { e.preventDefault(); change(save, 'move', entry, { to: to.value }, done, errorBox); } } },
    el('label', { className: 'field' }, '옮길 때', to),
    el('p', { className: 'hint' }, '그 시각의 글은 다른 때로 밀려나고, 비는 자리는 규칙대로 다시 골라요.'),
    errorBox, el('div', { className: 'form-foot' }, cancel(), save));
}

$('#plan-mine').addEventListener('change', async ({ target }) => {
  if (!await mayLeave()) { target.checked = !target.checked; return; }
  task = null;
  renderPlan();
});
wide.addEventListener('change', () => { if (state) renderPlan(); });
