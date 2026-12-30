// 설정의 계정: 계정마다 X와 Threads 연결, 올리는 방식, 올릴 시각과 장르를 정한다.
import { $, $$, accountOf, act, ask, avatar, el, icon, money, onSubmit, outLink, paint, placeNames, placeUsers, press, state, tag, toast } from './ui.js';

const LATER = '18:00';
let opened = null; // 펼쳐 둔 계정의 번호. 'new'는 새 계정
let form = null; // 펼쳐 둔 계정의 입력 칸
let changed = false; // 입력 칸에 아직 저장하지 않은 것이 있는지. 있으면 화면을 다시 그려도 같은 칸을 쓴다.
let waiting = false;
let approving = null; // Threads에서 승인하고 올 계정 { id, form }

/** 올리는 방식과 연결 상태를 한마디로 */
export function stateTag(account) {
  if (account.resting) return tag('쉬는 중');
  if (account.mode === 'test') return tag('시험 모드');
  return placeNames(account) ? tag('실제 게시', 'ok') : tag('연결 풀림', 'bad');
}
const errorLine = (text = '') => el('p', { className: 'error', role: 'alert', hidden: !text }, text);
const part = (title, ...children) => el('section', { className: 'part' }, el('h3', {}, title), ...children);

export function renderAccounts() {
  const { accounts, categoryNames, connections: { signIn, x, threads, storage }, mostAccounts, settings, automation } = state;
  const taken = new Set(accounts.flatMap((a) => a.categories));
  const free = Object.keys(categoryNames).filter((c) => !taken.has(c)).map((c) => categoryNames[c]);
  $('#free-box').hidden = !free.length;
  $('#free-genres').textContent = `맡은 계정이 없는 장르가 있어요: ${free.join(', ')}. 이 소식은 올라가지 않아요.`;
  $('#sign-error').hidden = !signIn.error || signIn.account !== null;
  $('#sign-error').textContent = signIn.error;
  $('#add-account').disabled = accounts.length >= mostAccounts;
  $('#accounts-note').textContent = `한 장르는 한 계정만 맡아요. X는 한 사람이 계정을 ${mostAccounts}개까지만 운영하게 해요.`;

  const focused = document.activeElement;
  paint('#accounts', [accounts.map(({ missed, ...a }) => a), signIn, x, threads, storage, approving?.id, settings, automation.on, opened], () => [
    ...accounts.map((account) => fold(account.id, [
      avatar(account.name),
      el('span', { className: 'what' }, el('strong', {}, account.name), el('small', {}, `${account.times.join(', ')} · ${placeUsers(account) || '연결한 곳 없음'}`)),
      stateTag(account),
    ], () => [xPart(account), threadsPart(account), way(account), inputs(account), ending(account)])),
    opened === 'new' && fold('new', [el('span', { className: 'avatar' }, icon('plus')), el('span', { className: 'what' }, el('strong', {}, '새 계정'))], () => [inputs(null)]),
  ]);
  if (form?.contains(focused)) focused.focus();

  if (waiting && !signIn.note && !signIn.error) toast('X 계정을 연결했어요.');
  waiting = Boolean(signIn.note);
}

/** 줄을 누르면 그 아래에 설정이 펼쳐진다. 한 번에 하나만 펼친다. */
function fold(id, summary, body) {
  const on = opened === id;
  return el('section', { className: 'fold', data: { account: id } },
    el('button', { type: 'button', 'aria-expanded': String(on), on: { click: () => open(on ? null : id) } }, ...summary, icon('chevron')),
    on && el('div', { className: 'fold-body' }, body()));
}

function open(id) {
  opened = id;
  changed = false;
  renderAccounts();
}

/* ---------- X와 Threads 연결 ---------- */

/** 연결을 끊으면 어떻게 되는지 */
function afterCut(account, place) {
  const left = placeNames(account, place);
  return `${account.mode !== 'live' ? '' : left ? `이제 ${left}에만 올려요. ` : `‘${account.name}’은(는) 시험 모드로 바뀌어요. `}언제든 다시 연결할 수 있어요.`;
}

function xPart(account) {
  const { connections: { signIn, x: hasApp, local }, cost: { perPost } } = state; // local은 이 PC에만 있는 다른 길. 없으면 null
  const { id, name, x, via, perMonth } = account;
  const mine = signIn.account === id;
  const errorBox = errorLine(mine ? signIn.error : '');

  const useApi = async (button) => {
    if (!hasApp) { location.hash = '#settings/x'; toast('먼저 X 앱의 Client ID를 넣어 주세요.'); return; }
    const sure = await ask({
      title: `‘${name}’ 계정을 X에 연결할까요?`,
      note: `X 화면으로 넘어가요. 지금 이 브라우저에서 X에 로그인한 계정으로 연결되니, ‘${name}’에 쓸 계정인지 먼저 확인해 주세요.`,
      yes: 'X로 가기',
    });
    const answer = sure && await act(button, 'x/connect', { account: id }, null, errorBox);
    if (answer) location.href = answer.url;
  };
  const useLocal = async (button) => { if (await ask(local.ask)) act(button, 'x/local', { account: id }, null, errorBox); };
  const cut = async (button) => {
    if (await ask({ title: `X의 @${x.username} 연결을 끊을까요?`, note: afterCut(account, 'x'), yes: '연결 끊기' })) act(button, 'x/disconnect', { account: id }, '연결을 끊었어요.', errorBox);
  };

  const about = mine && signIn.note ? signIn.note
    : !x ? `공식 API는 X가 허용하는 방법이에요. 글과 댓글 한 묶음에 ${money(perPost)}, 이 계정은 한 달에 많아도 ${money(perMonth)}예요. ${local?.about ?? ''}`
      : `@${x.username} 계정에 ${via === 'api' ? `공식 API로 올려요. 요금은 한 달에 많아도 ${money(perMonth)}예요.` : `올려요. ${local?.posting ?? ''}`}`;
  return part('X 연결', el('p', {}, about),
    !x && local?.closed && el('p', {}, local.closed),
    errorBox,
    el('div', { className: 'actions' }, x ? press('연결 끊기', cut) : [
      press('공식 API로 연결', useApi, { disabled: Boolean(signIn.note) }),
      local && !local.closed && press(local.button, useLocal, { disabled: Boolean(signIn.note) }),
    ]));
}

function threadsPart(account) {
  const { connections: { threads: hasApp, storage }, settings } = state;
  const { id, threads } = account;
  if (approving?.id === id) return approving.form;
  const errorBox = errorLine();

  const start = async (button) => {
    if (!hasApp) { location.hash = '#settings/threads'; toast('먼저 Threads 앱의 값을 넣어 주세요.'); return; }
    const answer = await act(button, 'threads/ask', { account: id }, null, errorBox);
    if (!answer) return;
    approving = { id, form: approval(id, answer.url) };
    renderAccounts();
    $('a', approving.form).focus();
  };
  const cut = async (button) => {
    if (await ask({ title: `Threads의 @${threads.username} 연결을 끊을까요?`, note: afterCut(account, 'threads'), yes: '연결 끊기' })) act(button, 'threads/disconnect', { account: id }, '연결을 끊었어요.', errorBox);
  };
  return part('Threads 연결', el('p', {}, `${threads ? `@${threads.username} 계정에 공식 API로 올려요` : '공식 API로 올려요'}. 요금은 없어요.`),
    threads && settings.pictures && !storage && el('p', {}, '지금은 글만 올라가요. 그림도 올리려면 ', el('a', { href: '#settings/storage' }, '그림 저장소'), '를 연결해 주세요.'),
    errorBox, el('div', { className: 'actions' }, threads ? press('연결 끊기', cut) : press('Threads에 연결', start)));
}

/** Threads는 승인한 뒤 이 화면으로 돌려보내 주지 않아서, 주소창에 나온 주소를 붙여 넣게 한다. */
function approval(id, url) {
  const close = () => { approving = null; renderAccounts(); };
  const box = el('form', { className: 'part', noValidate: true }, el('h3', {}, 'Threads 연결'),
    el('ol', { className: 'numbered' },
      el('li', {}, outLink(url, 'Threads 승인 화면 열기'), '를 누르고 승인해요. 지금 이 브라우저에서 Threads에 로그인한 계정으로 연결돼요.'),
      el('li', {}, '승인하면 열리지 않는 화면이 나와요. 그 화면의 주소를 모두 복사해서 아래에 붙여 넣어 주세요.')),
    el('div', { className: 'fields wide' }, el('label', {}, '승인한 뒤 주소창에 나온 주소', el('input', { name: 'pasted', required: true, autocomplete: 'off' }))),
    errorLine(),
    el('div', { className: 'actions' }, el('button', { className: 'primary' }, '연결'), press('취소', close)));
  onSubmit(box, 'threads/connect', () => ({ account: id, pasted: box.elements.pasted.value }), 'Threads 계정을 연결했어요.', close);
  return box;
}

/* ---------- 올리는 방식 ---------- */

function way(account) {
  const { id, name, mode, x, via, times, perMonth } = account;
  const names = placeNames(account);
  const errorBox = errorLine();
  const choose = async ({ target: radio }) => {
    const { connections, automation, settings, cost } = state;
    const live = radio.value === 'live';
    const price = x && via === 'api' ? ` X 요금은 ${automation.on ? `한 달에 많아도 ${money(perMonth)}` : `한 번에 많아도 ${money(cost.perPost)}`}예요.` : '';
    // 빠진 것이 있으면 묻지 않고 보내서, 무엇이 빠졌는지 서버가 알려 주게 한다.
    const sure = !live || !connections.kopis || !names || await ask({
      title: `‘${name}’ 글을 이제부터 ${names}에 실제로 올릴까요?`,
      note: (automation.on
        ? `매일 ${times.join(', ')}에 ${placeUsers(account)} 계정에 자동으로 공개돼요.${settings.extra ? ` 새 소식이 있으면 하루 ${settings.dailyMax}개까지 올라가요.` : ''}`
        : `‘지금 올리기’를 누르거나 자동 게시를 켜면 ${placeUsers(account)} 계정에 공개돼요.`) + price,
      yes: '실제 게시로 바꾸기',
    });
    const done = sure && await act(radio, 'accounts/mode', { id, mode: radio.value }, live ? '이제 실제로 올려요.' : '시험 모드로 바꿨어요.', errorBox);
    if (!done) for (const one of $$('input', errorBox.parentElement)) one.checked = one.value === mode;
  };
  const option = (value, title, text) => el('label', {}, el('input', { type: 'radio', name: `mode-${id}`, value, checked: mode === value, on: { change: choose } }), el('span', {}, el('strong', {}, title), text));
  return part('올리는 방식', el('div', { className: 'modes', role: 'radiogroup', 'aria-label': '올리는 방식' },
    option('test', '시험 모드', '글과 댓글을 만들어 기록만 남기고, 실제로 보내지는 않아요.'),
    option('live', '실제 게시', names ? `${names}에 글과 댓글을 올려요.` : 'X나 Threads에 연결한 다음 고를 수 있어요.')), errorBox);
}

/* ---------- 이름, 시각, 장르 ---------- */

function timeRow(value) {
  const row = el('div', {}, el('input', { type: 'time', value, required: true, ariaLabel: '올릴 시각' }),
    el('button', { type: 'button', className: 'icon-button', ariaLabel: `${value} 빼기`, on: { click: () => { row.remove(); changed = true; } } }, icon('close')));
  return row;
}

function inputs(account) {
  if (changed && form) return form;
  const { accounts, categoryNames } = state;
  const ownerOf = (c) => accounts.find((a) => a.id !== account?.id && a.categories.includes(c))?.name;
  const times = el('div', { className: 'times' }, (account?.times ?? ['12:00']).map(timeRow));
  const addTime = () => { times.append(timeRow(LATER)); changed = true; $$('input', times).at(-1).focus(); };
  form = el('form', { className: 'form part', noValidate: true, on: { input: () => { changed = true; } } },
    account && el('h3', {}, '이름, 시각, 장르'),
    el('div', { className: 'fields' }, el('label', {}, '계정 이름', el('input', { name: 'name', value: account?.name ?? '', required: true, maxLength: 20, autocomplete: 'off', placeholder: '이 화면에서 알아볼 이름' }))),
    el('fieldset', {}, el('legend', {}, '매일 올릴 시각'),
      el('div', { className: 'times' }, times, el('button', { type: 'button', on: { click: addTime } }, icon('plus'), el('span', {}, '시각 추가')))),
    el('fieldset', {}, el('legend', {}, '맡을 장르'),
      el('div', { className: 'checks' }, Object.entries(categoryNames).map(([value, name]) => el('label', { className: 'check' },
        el('input', { type: 'checkbox', name: 'category', value, checked: Boolean(account?.categories.includes(value)) }), el('span', {}, name, ownerOf(value) && el('small', {}, ownerOf(value)))))),
      el('p', { className: 'hint' }, '작은 글씨는 지금 그 장르를 맡은 계정이에요. 고르면 이 계정으로 옮겨 와요.')),
    errorLine(),
    el('div', { className: 'form-foot' }, !account && press('취소', () => open(null)), el('button', { className: 'primary' }, account ? '바꾼 내용 저장' : '계정 추가')));
  const { elements } = form;
  onSubmit(form, 'accounts/save', () => ({
    id: account?.id, name: elements.name.value,
    times: $$('input[type=time]', times).map((i) => i.value),
    categories: [...elements.category].filter((i) => i.checked).map((i) => i.value),
  }), account ? '저장했어요.' : '계정을 추가했어요. 이제 X나 Threads에 연결해 주세요.', (_, { saved }) => open(saved));
  return form;
}

/* ---------- 쉬기와 지우기 ---------- */

function ending(account) {
  const { id, name, resting } = account;
  const names = placeNames(account);
  const errorBox = errorLine();
  const rest = (button) => act(button, 'accounts/rest', { id, resting: !resting }, resting ? '다시 올려요.' : '이 계정은 쉬어요.', errorBox);
  const remove = async (button) => {
    const sure = await ask({
      title: `‘${name}’ 계정을 지울까요?`,
      note: `이 프로그램에서만 지워요.${names ? ` ${names}의 계정과 올린 글은 그대로 남아요.` : ''} 정해 둔 예정은 사라지고, 맡던 장르의 소식은 다른 계정에 맡길 때까지 올라가지 않아요. 기록은 남아요.`,
      yes: '계정 지우기',
    });
    if (sure && await act(button, 'accounts/remove', { id }, '계정을 지웠어요.', errorBox)) open(null);
  };
  return part('쉬기와 지우기', el('p', {}, resting ? '지금은 쉬고 있어서 아무 글도 올리지 않아요.' : '쉬게 하면 다시 켤 때까지 아무 글도 올리지 않아요.'), errorBox,
    el('div', { className: 'actions' }, press(resting ? '다시 올리기' : '이 계정 쉬기', rest), press('계정 지우기', remove)));
}

$('#add-account').addEventListener('click', () => { open('new'); $('.fold[data-account=new] input').focus(); });
/** 다른 화면에서 이 계정의 설정을 바로 연다. */
export function openAccount(id) {
  if (accountOf(id) && opened !== id) open(id);
}
