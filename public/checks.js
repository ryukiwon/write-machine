// 확인 필요 화면. 의심스러운 공연을 근거와 함께 보여 주고 대답을 받는다. 글은 대답할 때까지 다음 소식으로 올라간다.
import { $, act, el, kind, news, outLink, paint, press, state, table, tight, tile, today, when } from './ui.js';

const place = ({ when: day, venue }) => [day, venue].filter(Boolean).join(' · ');
/** 두 곳이 다르게 적은 날짜나 장소를 굵게 */
const against = (mine, other) => (mine.when === other.when ? [mine.when, ' · ', el('b', {}, mine.venue)] : [el('b', {}, mine.when), ` · ${mine.venue}`]);

/** 고를 수 있는 대답: [대답, 버튼에 적을 말, 누른 뒤에 알려 줄 말] */
const CHOICES = {
  name: () => [
    ['yes', '맞아요', '기억했어요. 같은 회사가 여는 이 가수의 공연은 다시 묻지 않아요.'],
    ['no', '다른 가수예요', '이 공연은 글에 쓰지 않아요.'],
  ],
  clash: ({ site }) => [
    ['kopis', 'KOPIS가 맞아요', 'KOPIS에 적힌 대로 써요.'],
    ['site', `${site} 쪽이 맞아요`, 'KOPIS에 적힌 공연은 글에 쓰지 않아요.'],
    ['both', '서로 다른 공연이에요', '둘 다 글에 써요.'],
  ],
  gone: () => [
    ['off', '취소됐어요', '다음에 프로그램이 깨어날 때, 알린 글에 댓글로 알려요.'],
    ['on', '그대로 열려요', '알린 글을 그대로 둬요.'],
  ],
};

/** 질문마다의 제목과 근거. rows는 [이름, 내용], links는 [주소, 글자] */
const LOOKS = {
  name: ({ artist, show, opening }) => {
    const row = show ?? opening;
    return {
      title: `‘${artist}’의 공연이 맞나요?`,
      rows: [['공연', row.title], ['일정', place(row)], ['티켓 오픈', opening && `${when(opening.opensAt)} (${opening.site})`], ['출연', show?.players], ['주최', show?.organizer]],
      links: [[show?.url, 'KOPIS에서 보기'], [opening?.url, `${opening?.site}에서 보기`], [news(row.title), '뉴스 찾아보기']],
    };
  },
  clash: ({ artist, show, opening }) => ({
    title: `‘${artist}’의 일정은 어느 쪽이 맞나요?`,
    rows: [['공연', show.title], ['KOPIS', against(show, opening)], [opening.site, against(opening, show)]],
    links: [[show.url, 'KOPIS에서 보기'], [opening.url, `${opening.site}에서 보기`]],
  }),
  gone: ({ artist, told, posts, others }) => ({
    title: `‘${artist}’의 공연이 취소됐나요?`,
    rows: [
      ['공연', told.title], ['알린 일정', place(told)], ['알린 글', posts.map((p) => `‘${p.account}’ ${when(p.slot)}`).join(', ')],
      ['같은 이름의 공연', others.map((o) => `${o.title} (${place(o)})`).join('\n') || 'KOPIS에 없어요'],
    ],
    links: [[news(`${artist} 공연 취소`), '취소 소식 찾아보기'], [told.url, 'KOPIS에서 보기']],
  }),
};

function question(q) {
  const { title, rows, links } = LOOKS[q.kind](q);
  return el('li', {}, tile('ask', 'amber'), el('div', {},
    el('h3', {}, title),
    el('small', {}, q.why),
    el('dl', { className: 'facts' }, rows.filter(([, text]) => text).map(([name, text]) => el('div', {}, el('dt', {}, name), el('dd', {}, text)))),
    el('div', { className: 'actions' }, CHOICES[q.kind](q.opening ?? {}).map(([answer, text, done]) => press(text, (button) => act(button, 'answer', { key: q.key, answer }, done)))),
    el('p', { className: 'links' }, links.filter(([url]) => url).map(([url, text]) => outLink(url, text)))));
}

export function renderChecks() {
  const { questions, changes, answered } = state.checks ?? { questions: [], changes: [], answered: [] };
  $('#nav-checks').textContent = questions.length || '';
  $('#ask-bar').hidden = !questions.length;
  $('#ask-bar p').textContent = `확인이 필요한 공연이 ${questions.length}건 있어요. 대답할 때까지 글에 쓰지 않고, 그 시각에는 다음 소식을 올려요.`;
  paint('#questions', [questions, today()], () => (questions.length ? questions.map(question)
    : el('li', { className: 'empty' }, el('div', {}, el('strong', {}, '지금은 확인할 것이 없어요'), '이름이나 날짜가 의심스러운 공연, 알린 뒤에 사라진 공연이 있으면 여기에서 물어봐요.'))));
  paint('#changes', [changes, today()], () => table(['알게 된 때', '공연', '바뀐 것', '장르'], changes.map((c) => [
    tight(when(c.at)),
    el('td', {}, outLink(c.url, c.title)),
    el('td', {}, c.facts.map(({ fact, from, to }) => el('span', { className: 'change' }, `${fact} ${from} → `, el('b', {}, to)))),
    tight(kind(c.category)),
  ]), [el('strong', {}, '아직 바뀐 일정이 없어요'), 'KOPIS에서 날짜, 시각, 장소가 바뀌면 여기에 남아요.']));
  $('#answered-card').hidden = !answered.length;
  paint('#answered', [answered, today()], () => table(['공연', '대답', ''], answered.map((a) => [
    el('td', {}, a.title, el('small', {}, a.artist)),
    el('td', {}, CHOICES[a.kind](a).find(([answer]) => answer === a.answer)[1], el('small', {}, when(a.at))),
    tight(press('되돌리기', (button) => act(button, 'answer/undo', { key: a.key }, '되돌렸어요.'), { className: 'quiet', ariaLabel: `${a.title} 대답 되돌리기` })),
  ])));
}
