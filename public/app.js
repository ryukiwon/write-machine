// 대시보드의 화면 전환과 오늘, 기록, 상품 링크, 공연·티켓, 설정 화면
import { openAccount, renderAccounts, stateTag } from './accounts.js';
import { renderChecks } from './checks.js';
import { renderPlan, showAccount } from './plan.js';
import {
  $, $$, DAY, SAMPLE, accountOf, act, activeGenres, addDays, ask, avatar, call, commas, copy, el, icon, kind, kstStamp, labelOf, liveNote, money, monthDay, onChange, onSubmit, outLink, paint, painted,
  person, picked, placeNames, placeUsers, poll, press, pressed, range, segments, setTag, shortDay, state, svg, table, tag, thread, tight, tile, today, when,
} from './ui.js';

const VIEWS = ['today', 'plan', 'checks', 'history', 'products', 'concerts', 'settings'];
const PAGE = 20;
// 색으로 구별하는 장르는 여덟까지. 나머지는 회색이고, 차트에서는 하나로 묶는다.
const PAINTED = ['idol', 'hiphop', 'jpop', 'trot', 'ballad', 'band', 'world', 'retro'];

let query = '';
let showCategory = 'all';
let showLimit = PAGE;
let logKind = 'all';

/* ---------- 오늘 ---------- */

const postState = (post) => ({
  running: ['warn', '올리는 중'],
  posted: post.mode === 'live' ? ['ok', '올렸어요'] : ['done', '시험 완료'],
  rested: ['', '쉬었어요'],
  reply_failed: ['bad', post.partly ? '한 곳 실패' : '댓글 실패'],
  failed: ['bad', '실패'],
}[post.status]);

const isBroken = ({ status }) => ['failed', 'reply_failed'].includes(status);

function renderToday() {
  const { automation, accounts, plan, posts, missed } = state;
  const running = posts.find((p) => p.status === 'running');
  const since = `${addDays(today(), -1)}${state.now.slice(10)}`;
  const broken = posts.filter((p) => p.canRetry && p.at > since);
  const active = accounts.filter((a) => !a.resting);
  const live = active.filter((a) => a.mode === 'live');
  const cut = live.filter((a) => !placeNames(a));
  const next = plan.find((e) => e.post);
  const together = next && plan.filter((e) => e.post && e.at === next.at);
  const nextIsLive = together?.some((e) => accountOf(e.account).mode === 'live');
  const nameOf = (post) => `‘${post.accountName}’ 글`;

  $('#today-title').textContent = running ? (running.mode === 'live' ? `${nameOf(running)}을 올리는 중이에요` : `${nameOf(running)}을 시험으로 만드는 중이에요`)
    : broken.length > 1 ? `글 ${broken.length}개가 제대로 올라가지 않았어요`
      : broken.length ? (broken[0].status === 'failed' ? `${nameOf(broken[0])}이 올라가지 않았어요` : `${nameOf(broken[0])}은 ${broken[0].partly ? '한 곳에만 올라갔어요' : '올라갔는데 댓글이 빠졌어요'}`)
        : !automation.known ? '상태를 확인하고 있어요'
          : !automation.on ? '자동 게시가 꺼져 있어요'
            : !next ? '앞으로 올릴 글이 없어요'
              : `다음 ${nextIsLive ? '글' : '시험'}${together.length > 1 ? ` ${together.length}개는` : '은'} ${when(next.at)}에 ${nextIsLive ? '올라가요' : '돌아가요'}`;
  const trouble = (running ?? broken[0])?.error ?? (cut.length && `‘${cut.map((a) => a.name).join('’, ‘')}’ 계정의 연결이 풀려서 올리지 못해요. 설정에서 다시 연결해 주세요.`);
  $('#today-sub').textContent = trouble || (live.length ? `계정 ${live.length}개는 실제로 올리고${active.length > live.length ? `, ${active.length - live.length}개는 시험으로 기록만 남겨요` : ' 있어요'}.`
    : '모든 계정이 시험 모드예요. 글과 댓글을 만들어 기록만 남기고 실제로 보내지는 않아요.') + (missed ? ` 제때 못 올린 글이 ${missed}개 있어서 이어서 올릴게요.` : '');
  $('#today-sub').className = trouble && !running ? 'bad' : '';

  $('#stale').hidden = !automation.stale;

  const setButton = (selector, busy, busyText, text) => {
    const button = $(selector);
    if (pressed.has(button)) return;
    button.disabled = busy;
    labelOf(button).textContent = busy ? busyText : text;
  };
  setButton('#run', Boolean(running), '진행 중…', live.length ? '지금 올리기' : '시험으로 돌려 보기');
  setButton('#collect', state.collecting, '일정 받는 중…', '일정 새로 받기');

  paint('#now', [accounts, plan.filter((e) => e.post).map((e) => [e.account, e.at, e.post.headline]), posts.filter((p) => p.status === 'running' || p.canRetry), today()], () => table(['계정', '다음 글', '상태'], accounts.map((account) => {
    const mine = plan.find((e) => e.account === account.id && e.post);
    const last = posts.find((p) => p.account === account.id);
    const failed = last && isBroken(last) && last.at > since;
    return [
      el('td', {}, el('span', { className: 'person' }, avatar(account.name), el('span', {}, el('a', { href: `#settings/accounts/${account.id}`, className: 'plain' }, account.name), el('small', {}, placeUsers(account) || '연결한 곳 없음')))),
      el('td', {}, mine ? el('a', { href: `#plan/${account.id}`, className: 'plain' }, mine.post.headline) : account.resting ? '쉬는 중이라 올리지 않아요' : '아직 알릴 소식이 없어요',
        mine && el('small', {}, when(mine.at) + (account.missed ? ` · 못 올린 글 ${account.missed}개` : ''))),
      tight(last?.status === 'running' ? tag('올리는 중', 'warn') : failed ? press('다시 시도', (button) => retry(button, last)) : stateTag(account)),
    ];
  })));

  $('#next-note').textContent = next ? `${when(next.at)} · ${accountOf(next.account).name} · ${next.post.reason}` : '';
  $('#next-link').hidden = !next;
  paint('#next', [next, next && accountOf(next.account)], () => (next
    ? [thread(next.post, accountOf(next.account), next.post.kind === 'text' ? null : undefined), next.post.sample && el('p', { className: 'hint' }, SAMPLE)]
    : el('p', { className: 'empty' }, el('strong', {}, '다음에 올릴 글이 없어요'), '일정을 새로 받거나 설정에서 계정의 장르를 더 골라 주세요.')));

  renderStats();
  renderSteps();
  renderTodo();
  renderMix();
  renderWeeks();
  renderSources();
}

/** 실패한 글을 다시 올린다. 실제로 나가는 경우에만 먼저 묻는다. */
async function retry(button, post) {
  const account = accountOf(post.account);
  if (post.goesLive && placeNames(account)) {
    const onlyReply = post.status === 'reply_failed' && !post.partly;
    const ok = await ask({
      title: onlyReply ? '빠진 댓글을 지금 달까요?' : post.partly ? '빠진 곳에 지금 올릴까요?' : '지금 올릴까요?',
      note: liveNote(account),
      yes: onlyReply ? '댓글 달기' : '올리기',
      content: post.resume ? thread(post, account, null)
        : post.unsure ? '보내다 끊긴 글이라 올라갔는지 먼저 확인해요. 올라가지 않았으면 지금 알맞은 공연을 새로 골라요.' : '올리기 직전에 가장 알맞은 공연을 골라요.',
    });
    if (!ok) return;
  }
  act(button, 'retry', { id: post.id });
}

/** 이번 주 월요일부터 주마다 열리는 공연을 장르별로 센다. 이미 시작한 공연은 이번 주에 넣는다. */
function weeklyShows() {
  const shows = picked(state.shows);
  const monday = addDays(today(), -((new Date(today()).getUTCDay() + 6) % 7));
  const weekOf = (ymd) => Math.max(0, Math.floor((Date.parse(ymd) - Date.parse(monday)) / (7 * DAY)));
  const last = Math.max(7, ...shows.map((s) => weekOf(s.start_date)));
  const weeks = Array.from({ length: last + 1 }, (_, i) => ({ start: addDays(monday, i * 7), total: 0, by: {} }));
  for (const { start_date: start, category } of shows) {
    const week = weeks[weekOf(start)];
    week.total += 1;
    week.by[category] = (week.by[category] ?? 0) + 1;
  }
  return weeks;
}

/** 점들을 부드럽게 잇는다. 선이 바닥 아래로 내려가지 않는다. */
function curve(points) {
  return points.slice(1).reduce((path, [x, y], i) => {
    const [px, py] = points[i];
    const mid = (px + x) / 2;
    return `${path}C${mid},${py} ${mid},${y} ${x},${y}`;
  }, `M${points[0]}`);
}

function spark(values, tone, about) {
  const top = Math.max(1, ...values);
  const line = curve(values.map((value, i) => [(i / (values.length - 1)) * 100, 30 - (value / top) * 26]));
  return svg('svg', { class: 'spark', viewBox: '0 0 100 32', preserveAspectRatio: 'none', role: 'img', 'aria-label': `${about}: ${values.join(', ')}` },
    svg('linearGradient', { id: `fade-${tone}`, x2: 0, y2: 1 }, svg('stop'), svg('stop', { offset: 1 })),
    svg('path', { class: 'wash', d: `${line}L100,32L0,32Z`, fill: `url(#fade-${tone})` }),
    svg('path', { d: line }));
}

function renderStats() {
  const { counts, posts, openings, now } = state;
  const shows = picked(state.shows).length;
  const opens = picked(openings);
  const openTimes = opens.flatMap((o) => [o.presale_at, o.open_at]).filter((time) => time >= now).sort();
  const days = (from) => Array.from({ length: 14 }, (_, i) => addDays(today(), from + i));
  const made = posts.filter((p) => ['posted', 'reply_failed'].includes(p.status) && p.at >= days(-13)[0]);
  const live = made.filter((p) => p.mode === 'live').length;
  const replies = made.filter((p) => p.hasReply);
  const perDay = (list, from, time) => days(from).map((day) => list.filter((item) => time(item).startsWith(day)).length);

  const cards = [
    { tone: 'orange', mark: 'music', href: '#concerts/shows', label: '글로 쓸 수 있는 공연', value: `${commas(shows)}건`, note: `모은 공연 ${commas(counts.shows)}건 가운데`, trend: weeklyShows().map((w) => w.total), about: '앞으로 주마다 열리는 공연 수' },
    { tone: 'teal', mark: 'ticket', href: '#concerts/openings', label: '예정된 티켓 오픈', value: `${opens.length}건`, note: openTimes.length ? `가장 빠른 오픈 ${when(openTimes[0])}` : '새로 나오면 먼저 알려요', trend: perDay(openTimes, 0, (time) => time), about: '앞으로 2주 동안 날마다 열리는 티켓 수' },
    { tone: 'blue', mark: 'send', href: '#history', label: '최근 2주 동안 만든 글', value: `${made.length}개`, note: `실제 게시 ${live}개, 시험 ${made.length - live}개`, trend: perDay(made, -13, (p) => p.at), about: '최근 2주 동안 날마다 만든 글 수' },
    { tone: 'amber', mark: 'bag', href: '#products', label: '최근 2주 동안 단 상품 댓글', value: `${replies.length}개`, note: counts.links ? `등록한 링크 ${counts.links}개` : '등록한 링크가 없어요', trend: perDay(replies, -13, (p) => p.at), about: '최근 2주 동안 날마다 단 상품 댓글 수' },
  ];
  paint('#stats', [cards], () => cards.map(({ tone, mark, href, label, value, note, trend, about }) => el('a', { className: 'card stat', href, data: { tone } },
    el('div', {}, el('p', {}, label), el('strong', {}, value), el('small', {}, note)), tile(mark, tone), spark(trend, tone, about))));
}

function renderSteps() {
  const last = state.posts.find((p) => p.status === 'running') ?? state.posts[0];
  const looks = {
    waiting: ['clock', 'gray', '대기'], running: ['loader', 'orange', '하는 중'], done: ['check', 'green', '끝'], skipped: ['minus', 'gray', '건너뜀'], failed: ['alert', 'red', '실패'],
  };
  $('#steps-note').textContent = last ? `${last.status === 'running' ? '시작' : '마지막 실행'} ${when(last.at)} · ${last.accountName}` : '한 번 돌리면 단계마다 어디까지 됐는지 보여요.';
  const [color, result] = last ? postState(last) : ['', ''];
  setTag($('#steps-state'), result, color);
  paint('#steps', [last?.steps, last?.id], () => state.steps.map(({ id, name }) => {
    const step = last?.steps.find((s) => s.id === id) ?? { state: 'waiting', note: '' };
    const [mark, tone, word] = looks[step.state];
    return el('li', { data: { state: step.state } }, tile(mark, tone),
      el('div', {}, el('strong', {}, name), step.note && el('small', {}, step.note)),
      el('span', { className: 'word' }, word));
  }));
}

function renderTodo() {
  const { connections, counts, accounts, automation } = state;
  const todo = [
    ['KOPIS 키 넣기', connections.kopis, '#settings/kopis'],
    ['상품 링크 등록하기', counts.links > 0, '#products'],
    ['X나 Threads에 연결하기', accounts.some((a) => placeNames(a)), '#settings/accounts'],
    ['실제 게시로 바꾸기', accounts.some((a) => a.mode === 'live'), '#settings/accounts'],
    ['자동 게시 켜기', automation.on || !automation.known, '#settings/auto'],
  ];
  const finished = todo.filter(([, ok]) => ok).length;
  $('#todo-card').hidden = finished === todo.length;
  $('#todo-count').textContent = `${todo.length}개 중 ${finished}개 끝`;
  $('#todo-bar').style.width = `${(finished / todo.length) * 100}%`;
  paint('#todo', todo, () => todo.map(([text, ok, href]) => el('li', {},
    ok ? el('span', {}, el('i', {}, icon('check')), text) : el('a', { href }, el('i', {}), text, icon('chevron')))));
}

/** 장르 하나로 쓸 수 있는 글감. 공연과 티켓 오픈을 함께 센다. */
const countOf = (category) => [...state.shows, ...state.openings].filter((item) => item.category === category).length;

function renderMix() {
  const parts = activeGenres().map((category) => ({ category, name: state.categoryNames[category], n: countOf(category) }))
    .sort((a, b) => b.n - a.n);
  const total = parts.reduce((sum, { n }) => sum + n, 0);
  paint('#mix', parts, () => (total
    ? parts.map(({ category, name, n }) => el('li', { data: { category } }, el('span', {}, name), el('strong', {}, `${n}건`), el('small', {}, `${Math.round((n / total) * 100)}%`),
      el('i', { style: `width: ${(n / parts[0].n) * 100}%` })))
    : el('li', { className: 'empty' }, '아직 글로 쓸 수 있는 공연이 없어요.')));
}

function renderWeeks() {
  const { categoryNames } = state;
  const categories = activeGenres();
  const weeks = weeklyShows();
  const plain = categories.filter((c) => !PAINTED.includes(c)).sort((a, b) => countOf(b) - countOf(a));
  const rest = plain.slice(0, 3).map((c) => categoryNames[c]).join(', ') + (plain.length > 3 ? ' 등' : '');
  const groups = [...PAINTED.filter((c) => categories.includes(c)).map((c) => [c, [c]]), ...(plain.length ? [['rest', plain]] : [])];
  const sum = (by, members) => members.reduce((n, c) => n + (by[c] ?? 0), 0);
  const most = (by) => categories.filter((c) => by[c]).sort((a, b) => by[b] - by[a]);
  paint('#weeks-legend', [groups, rest], () => groups.map(([category]) => el('li', { data: { category } }, categoryNames[category] ?? rest)));
  paint('#weeks', [weeks, categories], () => {
    const top = Math.max(1, ...weeks.map((w) => w.total));
    const step = [1, 2, 5, 10, 20, 50].find((n) => top / n <= 4) ?? 100;
    const max = Math.ceil(top / step) * step;
    const tip = el('div', { className: 'tip', role: 'status', hidden: true });
    const columns = weeks.map((week, i) => el('div', { className: 'week' },
      groups.filter(([, members]) => sum(week.by, members)).map(([category, members]) => el('i', { data: { category }, style: `height: ${(sum(week.by, members) / max) * 100}%` })),
      i % 4 === 0 && el('span', {}, monthDay(week.start))));
    let at = null;
    const show = (i) => {
      at = i === null ? null : Math.min(weeks.length - 1, Math.max(0, i));
      columns.forEach((column, n) => column.classList.toggle('on', n === at));
      tip.hidden = at === null;
      if (at === null) return;
      const { start, total, by } = weeks[at];
      tip.replaceChildren(el('small', {}, `${shortDay(start)}부터 한 주`), el('strong', {}, `${total}건`),
        ...most(by).map((c) => el('span', { data: { category: c } }, categoryNames[c], el('b', {}, by[c]))));
      const left = at < weeks.length / 2;
      tip.style.left = left ? `${((at + 1) / weeks.length) * 100}%` : 'auto';
      tip.style.right = left ? 'auto' : `${((weeks.length - at) / weeks.length) * 100}%`;
    };
    const bars = el('div', {
      className: 'bars', tabIndex: 0, role: 'group', 'aria-label': '주별 공연 수. 왼쪽과 오른쪽 화살표로 한 주씩 볼 수 있어요.',
      on: {
        pointermove: (e) => { const box = e.currentTarget.getBoundingClientRect(); show(Math.floor(((e.clientX - box.left) / box.width) * weeks.length)); },
        pointerleave: () => show(null),
        blur: () => show(null),
        keydown: (e) => {
          const move = { ArrowLeft: -1, ArrowRight: 1 }[e.key];
          if (!move) return;
          e.preventDefault();
          show(at === null ? 0 : at + move);
        },
      },
    }, columns, tip);
    const lines = Array.from({ length: max / step + 1 }, (_, i) => el('span', { className: 'gridline', style: `bottom: ${((i * step) / max) * 100}%` }, el('b', {}, i * step)));
    return [
      el('div', { className: 'plot' }, lines, bars),
      el('details', {}, el('summary', {}, '표로 보기'), el('div', { className: 'table' }, table(['주', '공연', '장르별'],
        weeks.map(({ start, total, by }) => [tight(range(start, addDays(start, 6))), tight(`${total}건`), most(by).map((c) => `${categoryNames[c]} ${by[c]}`).join(', ')])))),
    ];
  });
}

function renderSources() {
  const { kopis, sites, counts } = state;
  const last = [kopis, ...sites].map((source) => source?.at).filter(Boolean).sort().at(-1);
  $('#sources-note').textContent = last ? `${when(kstStamp(last))}에 마지막으로 확인했어요.` : '';
  paint('#sources', [kopis, sites, counts], () => {
    const source = (mark, name, text, info, waiting) => el('li', {}, tile(mark, info?.ok === false ? 'red' : waiting ? 'gray' : 'teal'), el('div', {},
      el('strong', {}, name), el('small', {}, text),
      info?.note && el('small', {}, info.note),
      info?.ok === false && el('small', { className: 'bad' }, info.error)));
    const shows = kopis?.at ? `공연 ${commas(counts.shows)}건 가운데 ${commas(counts.matched)}건을 글로 쓸 수 있어요.`
      : counts.samples ? `키를 넣기 전이라 예시 공연 ${counts.samples}건을 쓰고 있어요.` : '아직 받지 않았어요.';
    const found = (site) => {
      if (site.id === 'news') return `기사 ${commas(site.count)}건의 제목에서 취소 소식을 찾아봤어요.`;
      return site.upcoming ? `앞으로 열릴 티켓이 ${site.upcoming}건 있어요.` : '앞으로 열릴 티켓이 아직 없어요.';
    };
    return [
      source('database', 'KOPIS', shows, kopis, !kopis?.at),
      ...sites.map((site) => source(site.id === 'news' ? 'ask' : 'ticket', site.url ? outLink(site.url, site.name) : site.name,
        !site.on ? '받지 않도록 꺼 두었어요.' : !site.at ? '아직 받지 않았어요.' : found(site), site, !site.on || !(site.upcoming || (site.id === 'news' && site.at)))),
    ];
  });
}

/* ---------- 기록 ---------- */

const LOG_KINDS = [
  ['all', '전체', () => true],
  ['live', '실제', (post) => post.mode === 'live' && post.status !== 'rested'],
  ['test', '시험', (post) => post.mode === 'test' && post.status !== 'rested'],
  ['failed', '실패', isBroken],
];

/** 며칠 전 자리를 뒤늦게 채운 글인지 */
const isLate = ({ slot, at, status }) => slot.length === 16 && status !== 'failed' && slot.slice(0, 10) < at.slice(0, 10);

function renderHistory() {
  const { posts, cost } = state;
  $('#history-sub').textContent = cost.perMonth || cost.spent
    ? `이번 달 X 요금은 약 ${money(cost.spent)}예요. 실제 청구액은 X 개발자 콘솔에서 확인해 주세요.`
    : '실제로 올린 글과 시험으로 만든 글이 모두 남아요.';
  const select = $('#log-account');
  const names = [...new Map([...state.accounts.map((a) => [a.id, a.name]), ...posts.map((p) => [p.account, p.accountName])])];
  paint('#log-account', names, () => [el('option', { value: '' }, '모든 계정'), ...names.map(([value, name]) => el('option', { value, selected: String(value) === select.value }, name))]);
  const ofAccount = posts.filter((p) => !select.value || p.account === Number(select.value));
  const kinds = LOG_KINDS.map(([id, name, test]) => [id, name, ofAccount.filter(test).length]);
  paint('#log-filter', [kinds, logKind], () => segments(kinds, logKind, (id) => { logKind = id; renderHistory(); }));
  const list = ofAccount.filter(LOG_KINDS.find(([id]) => id === logKind)[2]);
  const looks = { running: ['loader', 'orange'], posted: ['check', 'green'], rested: ['minus', 'gray'], reply_failed: ['alert', 'red'], failed: ['alert', 'red'] };
  paint('#log', [list, today()], () => (list.length ? list.map((post) => {
    const [color, text] = postState(post);
    return el('li', { data: { state: post.status } },
      tile(...looks[post.status]),
      el('div', {},
        el('h3', {}, post.status === 'rested' ? post.reason : post.headline ?? '글을 만들기 전에 멈췄어요'),
        el('small', {}, `${when(post.at)} · ${post.accountName}${isLate(post) ? ` · ${shortDay(post.slot.slice(0, 10))} ${post.slot.slice(11)}에 못 올린 글을 이어서 올렸어요` : ''}`),
        post.error && el('small', { className: 'bad' }, post.error),
        post.main && el('details', {}, el('summary', {}, '글과 댓글 보기'), thread(post, accountOf(post.account) ?? { name: post.accountName }, null))),
      el('div', { className: 'feed-side' },
        post.mode === 'test' && isBroken(post) && tag('시험'),
        tag(text, color),
        post.links.map(({ name, url }) => outLink(url, `${name}에서 보기`)),
        post.canRetry && press('다시 시도', (button) => retry(button, post))));
  }) : el('li', { className: 'empty' }, el('div', {}, el('strong', {}, posts.length ? '여기에 맞는 글이 없어요' : '아직 만든 글이 없어요'), posts.length ? '다른 갈래를 골라 주세요.' : '위쪽의 ‘시험으로 돌려 보기’를 누르면 여기에 쌓여요.'))));
}

/* ---------- 상품 링크 ---------- */

function renderProducts() {
  const { links, wantLinks, accounts } = state;
  $('#want-box').hidden = !wantLinks.length;
  paint('#wants', wantLinks, () => wantLinks.map(({ name, category, search }) => el('li', {},
    avatar(name, category),
    el('div', {}, el('strong', {}, name), el('small', {}, search)),
    el('button', {
      type: 'button', className: 'icon-button', title: '검색어 복사', ariaLabel: `‘${search}’ 복사`,
      on: {
        click: () => {
          const form = $('#link-form');
          form.elements.artist.value = name;
          form.elements.name.focus();
          copy(search, `‘${search}’를 복사했어요. 쿠팡 파트너스나 토스쇼핑에서 찾아 주세요.`);
        },
      },
    }, icon('copy')))));
  const names = accounts.map((a) => [a.id, a.name]);
  paint('#link-account', names, () => [el('option', { value: '' }, '모든 계정'), ...names.map(([value, name]) => el('option', { value }, name))]);
  paint('#links', [links, names], () => table(['상품', '판매처', '아티스트', '쓸 계정', '쓴 횟수', ''], links.map((link) => [
    el('td', {}, link.name, el('small', {}, outLink(link.url, link.url.length > 60 ? `${link.url.slice(0, 58)}…` : link.url))),
    tight(link.platform === 'coupang' ? '쿠팡' : '토스쇼핑'),
    link.artist ? person(link.artist) : '공용',
    link.account ? accountOf(link.account)?.name ?? '지운 계정' : '모든 계정',
    tight(`${link.use_count}번`),
    tight(press('지우기', (button) => act(button, 'links/remove', { id: link.id }, '링크를 지웠어요.'), { className: 'quiet', ariaLabel: `${link.name} 링크 지우기` })),
  ]), [el('strong', {}, '등록한 링크가 없어요'), '망원경이나 응원봉 건전지처럼 어느 공연에나 맞는 상품을 공용으로 두세 개 넣어 두면 모든 글에 댓글이 달려요.']));
  paint('#artist-names', state.artistNames, () => state.artistNames.map((value) => el('option', { value })));
}

/* ---------- 공연·티켓 ---------- */

/** 모으기는 했지만 글에 쓰지 않는 까닭 */
const DOUBTS = { cancelled: '취소됐거나 미뤄져서 글에 쓰지 않아요. ', waiting: '확인이 필요해서 아직 글에 쓰지 않아요. ', answered: '대답한 대로 글에 쓰지 않아요. ' };
const doubt = ({ doubt: why }) => why && el('small', {}, ...(why === 'checking' ? ['KOPIS에서 사라져서 다시 확인하고 있어요. 그동안 글에 쓰지 않아요.'] : [DOUBTS[why], el('a', { href: '#checks' }, '확인 필요에서 보기')]));

function renderConcerts() {
  const { counts, categoryNames } = state;
  $('#concerts-sub').textContent = counts.samples
    ? '지금은 예시 공연이라 날짜가 실제와 달라요. KOPIS 키를 넣으면 앞으로 다섯 달치 공연을 매일 새로 받아요.'
    : `앞으로 다섯 달 안에 열리는 공연 ${commas(counts.shows)}건을 모았어요. 어린이 공연과 이미 시작한 뮤지컬·연극은 뺐어요.`;

  const words = query.trim().toLowerCase();
  const found = (...fields) => !words || fields.some((field) => field?.toLowerCase().includes(words));
  const none = (title, help) => (words ? [el('strong', {}, `‘${query.trim()}’에 맞는 공연이 없어요`), '다른 이름이나 공연장으로 찾아 보세요.'] : [el('strong', {}, title), help]);

  const shows = picked(state.shows);
  $('#nav-shows').textContent = shows.length ? commas(shows.length) : '';
  $('#count-shows').textContent = commas(shows.length);
  const inGenre = (c) => shows.filter((s) => s.category === c).length;
  const filters = [['all', '전체', shows.length], ...activeGenres().map((c) => [c, categoryNames[c], inGenre(c)]).filter(([, , n]) => n)];
  if (!filters.some(([id]) => id === showCategory)) showCategory = 'all';
  paint('#show-filter', [filters, showCategory], () => segments(filters, showCategory, (id) => { showCategory = id; showLimit = PAGE; renderConcerts(); }));
  const visible = shows.filter((s) => (showCategory === 'all' || s.category === showCategory) && found(s.artist, s.title, s.venue));
  paint('#shows', [visible, showLimit, words], () => [
    table(['날짜', '이름', '공연', '장르'], visible.slice(0, showLimit).map((s) => [
      tight(range(s.start_date, s.end_date)),
      el('td', {}, person(s.artist, s.category)),
      el('td', {}, s.title, el('small', {}, s.rank ? `${s.venue} · 예매 ${s.rank}위` : s.venue), doubt(s)),
      tight(kind(s.category)),
    ]), none('글로 쓸 수 있는 공연이 없어요', '일정을 새로 받거나 설정에서 계정의 장르를 더 골라 주세요.')),
    visible.length > showLimit && el('div', { className: 'more' }, press(`${commas(visible.length - showLimit)}건 더 보기`, () => { showLimit = Infinity; renderConcerts(); })),
  ]);

  const known = picked(state.openings);
  $('#count-openings').textContent = known.length;
  const openings = ($('#openings-all').checked ? state.openings : known).filter((o) => found(o.artist, o.title, o.venue));
  paint('#openings', [openings, words, today()], () => table(['여는 때', '공연', '예매처', '장르'], openings.map((o) => [
    tight(when(o.open_at), o.presale_at && el('small', {}, `${o.presale_name ?? '선예매'} ${when(o.presale_at)}`)),
    el('td', {}, o.url ? outLink(o.url, o.title) : o.title, (o.show_when || o.venue) && el('small', {}, [o.show_when, o.venue].filter(Boolean).join(' ')), doubt(o)),
    tight(o.site),
    tight(o.manual ? press('지우기', (button) => act(button, 'openings/remove', { id: o.id }, '지웠어요.'), { className: 'quiet', ariaLabel: `${o.title} 지우기` }) : kind(o.category) || ''),
  ]), none('예정된 티켓 오픈이 없어요', '고른 장르의 티켓이 열리기 전날과 당일에 알림 글이 먼저 나가요.')));

  $('#count-unmatched').textContent = state.unmatched.length;
  const unmatched = state.unmatched.filter((s) => found(s.title, s.venue));
  paint('#unmatched', [unmatched, words], () => table(['날짜', '공연', ''], unmatched.map((s) => [
    tight(shortDay(s.start_date)),
    el('td', {}, s.title, el('small', {}, s.venue)),
    tight(press('아티스트로 추가', openArtistForm)),
  ]), none('장르를 모르는 공연이 없어요', '제목만으로 장르를 알아내지 못한 공연이 있으면 여기에 나와요.')));
  paint('#artist-category', categoryNames, () => Object.entries(categoryNames).map(([value, name]) => el('option', { value }, name)));
}

function openArtistForm() {
  const form = $('#artist-form');
  $('#artist-adder').open = true;
  form.reset();
  form.scrollIntoView({ block: 'center' });
  form.elements.name.focus({ preventScroll: true });
}

/* ---------- 설정 ---------- */

/** 켜고 끄는 설정 */
const SWITCHES = ['extra', 'makeUp', 'talk', 'pictures'];

function renderSettings() {
  const { settings, automation, connections, accounts } = state;
  const toggle = $('#auto-toggle');
  toggle.setAttribute('aria-checked', String(automation.on));
  if (!pressed.has(toggle)) toggle.disabled = !automation.known;
  const times = [...new Set(accounts.filter((a) => !a.resting).flatMap((a) => a.times))].sort();
  const more = [settings.extra && `새 소식이 있으면 계정마다 하루 ${settings.dailyMax}개까지 더 만들어요.`, settings.makeUp && '제때 못 올린 글은 PC가 켜진 뒤에 이어서 올려요.'].filter(Boolean).join(' ');
  $('#auto-note').textContent = automation.on
    ? `매일 ${times.join(', ')}에 계정마다 정해진 대로 올려요. 이 화면을 닫아도 돼요. ${more || '제시각에 못 하면 1시간 뒤와 3시간 뒤에 다시 챙겨요.'}`
    : 'Windows 작업 스케줄러에 등록해서 매일 정한 시각에 올려요. 절전 중이면 깨우고, 꺼져 있었다면 켜진 뒤에 올려요. 노트북은 충전기를 꽂아 두어야 깨어나요.';
  const form = $('#schedule-form').elements;
  const saved = JSON.stringify(settings);
  if (painted.get('more') !== saved) {
    painted.set('more', saved);
    for (const name of SWITCHES) form[name].checked = settings[name];
    form.dailyMax.value = settings.dailyMax;
  }
  paint('#sites', state.sites.map(({ id, on }) => [id, on]), () => state.sites.map(({ id, name, about, on }) => el('label', { className: 'check', title: about },
    el('input', { type: 'checkbox', name: 'site', value: id, checked: on }), name, el('small', {}))));
  for (const site of state.sites) $('small', $(`#sites [value=${site.id}]`).parentElement).textContent = site.upcoming || '';

  for (const keys of $$('.keys')) {
    const { group } = keys.dataset;
    const filled = connections[group];
    const failed = group === 'kopis' && state.kopis?.ok === false;
    setTag($('[data-state]', keys), !filled ? '연결 안 됨' : failed ? '확인 필요' : ['x', 'threads'].includes(group) ? '저장됨' : '연결됨', !filled ? '' : failed ? 'bad' : 'ok');
    for (const input of $$('input', keys)) input.placeholder = filled ? '저장돼 있어요. 바꿀 때만 다시 넣어 주세요.' : '';
  }
  $('#callback').textContent = connections.callback;
  $('[name=threadsBack]').defaultValue = connections.threadsBack;
  renderAccounts();
}

function renderSidebar() {
  const { automation, accounts, plan } = state;
  const active = accounts.filter((a) => !a.resting);
  const live = active.filter((a) => a.mode === 'live').length;
  const next = plan.find((e) => e.post)?.at;
  paint('#me', [active.length, live, automation, next, today()], () => [
    el('span', { className: 'avatar', 'aria-hidden': 'true' }, icon('user')),
    el('div', {}, el('strong', {}, `계정 ${active.length}개`),
      el('small', {}, `${live ? `실제 게시 ${live}개` : '모두 시험 모드'} · ${!automation.known ? '확인하는 중' : !automation.on ? '자동 게시 꺼짐' : next ? `다음 ${when(next)}` : '예정 없음'}`)),
  ]);
}

onChange(() => {
  renderSidebar();
  renderToday();
  renderPlan();
  renderChecks();
  renderHistory();
  renderProducts();
  renderConcerts();
  renderSettings();
  followHash();
});

/* ---------- 지금 올리기 ---------- */

const runDialog = $('#run-dialog');
const runAccount = $('#run-account');
const runOk = $('#run-ok');

/** 고른 계정에 지금 올리면 나갈 글을 보여 준다. */
async function previewNow() {
  const account = accountOf(Number(runAccount.value));
  const live = account.mode === 'live';
  $('#run-note').textContent = !live ? '시험 모드라서 기록만 남고 실제로 올라가지는 않아요.'
    : !placeNames(account) ? '계정 연결이 풀려 있어요. 설정에서 다시 연결해 주세요.'
      : liveNote(account);
  runOk.textContent = live ? '올리기' : '시험으로 돌려 보기';
  runOk.disabled = true;
  $('#run-error').hidden = true;
  $('#run-post').replaceChildren(el('p', { className: 'empty' }, '올릴 글을 고르고 있어요.'));
  const answer = await call('preview', { account: account.id }).catch((error) => { $('#run-post').replaceChildren(el('p', { className: 'error' }, error.message)); });
  if (!answer || Number(runAccount.value) !== account.id) return;
  $('#run-post').replaceChildren(answer.preview ? thread(answer.preview, account)
    : el('p', { className: 'empty' }, el('strong', {}, '지금은 알릴 소식이 없어요'), '새 소식이 들어오면 정해진 시각에 올라가요.'));
  runOk.disabled = !answer.preview || (live && !placeNames(account));
}

$('#run').addEventListener('click', () => {
  const next = state.plan.find((e) => e.post)?.account;
  runAccount.replaceChildren(...state.accounts.filter((a) => !a.resting).map((a) => el('option', { value: a.id, selected: a.id === next }, a.name)));
  runDialog.showModal();
  previewNow();
});
runAccount.addEventListener('change', previewNow);
$('#run-post').addEventListener('click', (e) => { if (e.target.closest('a')) runDialog.close(); }); // 상품 링크 넣기를 누르면 그 화면이 보이게
runOk.addEventListener('click', async () => {
  if (!await act(runOk, 'run', { account: Number(runAccount.value) }, null, $('#run-error'))) return;
  runDialog.close();
  location.hash = '#today';
});

/* ---------- 누르는 것들 ---------- */

function setMenu(open) {
  document.body.classList.toggle('menu-open', open);
  $('.page').inert = open;
  $('#menu').setAttribute('aria-expanded', String(open));
}
$('#menu').addEventListener('click', () => { setMenu(true); $('.sidebar nav a[aria-current]')?.focus(); });
$('#scrim').addEventListener('click', () => setMenu(false));
addEventListener('keydown', (e) => { if (e.key === 'Escape' && document.body.matches('.menu-open')) { setMenu(false); $('#menu').focus(); } });

let shown;
const markCurrent = (links, hash) => {
  for (const link of links) if (link.hash === hash) link.setAttribute('aria-current', 'page'); else link.removeAttribute('aria-current');
};
/** 주소의 #화면/부분을 보고 화면과 갈래를 고른다. 부분은 갈래 이름이거나 그 안의 한 칸이고, 업로드 예정에서는 계정의 번호다. */
function route() {
  const [name, part] = location.hash.slice(1).split('/');
  const id = VIEWS.includes(name) ? name : 'today';
  for (const view of VIEWS) $(`#view-${view}`).hidden = view !== id;
  const view = $(`#view-${id}`);
  const target = part && $(`[data-part="${CSS.escape(part)}"]`, view);
  const tabs = $$('.tabs a', view).map((link) => link.hash.split('/')[1]);
  const tab = tabs.includes(part) ? part : target?.closest('[data-tab]').dataset.tab ?? tabs[0];
  for (const piece of $$('[data-tab]', view)) piece.hidden = piece.dataset.tab !== tab;
  markCurrent($$('.tabs a', view), `#${id}/${tab}`);
  $('.tabs [aria-current]', view)?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  markCurrent($$('.sidebar nav a'), `#${id}`);
  setMenu(false);
  if (shown !== id) scrollTo(0, 0);
  shown = id;
  if (target) { target.scrollIntoView(); $('input, button', target)?.focus({ preventScroll: true }); }
  followHash();
}
/** 주소에 적힌 계정을 보여 준다. 계정은 자료를 받은 뒤에야 알 수 있어서, 화면을 그릴 때마다 본다. */
function followHash() {
  const [name, part, item] = location.hash.slice(1).split('/');
  if (!state) return;
  if (name === 'plan') showAccount(part);
  if (name === 'settings' && item) {
    history.replaceState(null, '', `#settings/${part}`); // 접어도 다시 펼쳐지지 않게 한 번만 연다.
    openAccount(Number(item));
  }
}
addEventListener('hashchange', route);

function search() {
  if (!location.hash.startsWith('#concerts')) location.hash = '#concerts/shows';
  setTimeout(() => $('#find').focus());
}
$('#find-open').addEventListener('click', search);
addEventListener('keydown', (e) => { if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') { e.preventDefault(); search(); } });
$('#find').addEventListener('input', (e) => { query = e.target.value; showLimit = PAGE; renderConcerts(); });

function showTheme() {
  const dark = document.documentElement.dataset.theme === 'dark';
  $('#theme').replaceChildren(icon(dark ? 'sun' : 'moon'));
  $('#theme').setAttribute('aria-label', dark ? '밝은 화면으로 바꾸기' : '어두운 화면으로 바꾸기');
}
$('#theme').addEventListener('click', () => {
  const { dataset } = document.documentElement;
  dataset.theme = dataset.theme === 'dark' ? 'light' : 'dark';
  localStorage.setItem('theme', dataset.theme);
  showTheme();
});

$('#collect').addEventListener('click', (e) => act(e.currentTarget, 'collect', {}));

const values = (form) => Object.fromEntries(new FormData(form));
const reset = (form) => { form.reset(); $('input', form).focus(); };

// 넣은 글에 등록된 링크가 그대로 들어 있으면 바꾸지 않은 것이다.
onSubmit($('#link-form'), 'links/add', values, () => {
  const { value } = $('#link-form').elements.url;
  return state.links.some(({ url }) => value.includes(url)) ? '링크를 등록했어요.' : '내 링크로 바꿔서 등록했어요.';
}, reset);
onSubmit($('#opening-form'), 'openings/add', values, '티켓 오픈을 넣었어요.', reset);
onSubmit($('#artist-form'), 'artists/add', values, '아티스트를 추가하고 공연을 다시 분류했어요.', reset);
onSubmit($('#schedule-form'), 'settings', (form) => ({
  sites: $$('input[name=site]:checked', form).map((i) => i.value),
  ...Object.fromEntries(SWITCHES.map((name) => [name, form.elements[name].checked])),
  dailyMax: Number(form.elements.dailyMax.value),
}), '저장했어요.');
for (const form of $$('.keys')) {
  const forApp = ['x', 'threads'].includes(form.dataset.group); // 앱의 값을 넣은 다음에는 계정마다 연결해야 한다.
  onSubmit(form, 'keys', (f) => Object.fromEntries(Object.entries(values(f)).filter(([, v]) => v.trim())), forApp ? '저장했어요. 이제 계정마다 연결해 주세요.' : '연결했어요.', (f) => {
    f.reset();
    if (forApp) location.hash = '#settings/accounts';
  });
}

$('#my-ip').addEventListener('click', async (e) => {
  const answer = await act(e.currentTarget, 'my-ip', {});
  if (!answer) return;
  $('#my-ip-now').textContent = answer.myIp;
  copy(answer.myIp, '인터넷 주소를 복사했어요. 출발지 IP 칸에 붙여 넣어 주세요.');
});
$('#copy-callback').addEventListener('click', () => copy(state.connections.callback, '주소를 복사했어요. 앱의 Callback URL 칸에 붙여 넣어 주세요.'));
$('#copy-back').addEventListener('click', () => copy($('[name=threadsBack]').value.trim(), '주소를 복사했어요. Meta 개발자 화면의 주소 칸 세 곳에 붙여 넣어 주세요.'));
$('#sync').addEventListener('click', (e) => act(e.currentTarget, 'automation', { on: true }, '새 시각으로 맞췄어요.'));
$('#openings-all').addEventListener('change', renderConcerts);
$('#log-account').addEventListener('change', renderHistory);
$('#auto-toggle').addEventListener('click', (e) => act(e.currentTarget, 'automation', { on: !state.automation.on }, state.automation.on ? '자동 게시를 껐어요.' : '자동 게시를 켰어요.'));

showTheme();
route();
poll();
