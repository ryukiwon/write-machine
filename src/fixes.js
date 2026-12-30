// 이미 올린 글에 적은 날짜, 시각, 장소가 바뀌거나 공연이 취소되면 그 글에 댓글을 달아 알린다. 취소는 확실한 근거가 있거나 사람이 확인했을 때만 알린다.
import { getAccount, rulesOf, saveAccount } from './accounts.js';
import { CHANNELS, sentTo } from './channels.js';
import { readDoubts } from './checks.js';
import { composeFix } from './compose.js';
import { transaction } from './db.js';
import { changesOf, openingFacts, showFacts } from './facts.js';
import { send, testPublisher, update } from './pipeline.js';
import { connectThreads, connectX } from './platforms/connect.js';
import { stamp } from './time.js';

const UNTIL = { show: (row) => `${row.start_date} 23:59`, open: (row) => [row.presale_at, row.open_at].filter(Boolean).sort().at(-1) };
const FACTS = { show: showFacts, open: openingFacts };
const STALE_MINUTES = 30; // 보내던 실행이 이보다 오래 소식이 없으면 멈춘 것으로 보고 다시 맡는다.

/** 올라간 것을 뒤늦게 안 곳에, 그동안 다른 곳에 쓴 댓글도 쓴다. */
const missedAt = (places, fixes) => places.flatMap((place) => fixes
  .filter((fix) => !fixes.some((f) => (f.place ?? 'x') === place && f.at === fix.at && f.text === fix.text))
  .map(({ at, text, until }) => ({ place, at, text, until, id: null })));

/**
 * 바로잡을 글마다, 그 글이 올라간 곳마다 댓글을 써 둔다. 보내는 것은 sendFixes가 한다. 한 댓글에 다 못 적은 것은 다음에 적는다.
 * 여러 실행이 한꺼번에 돌아도 같은 댓글을 두 번 쓰지 않게 한 번에 읽고 적는다.
 */
export const writeFixes = (db, now) => transaction(db, () => {
  const { stopped, off } = readDoubts(db);
  const find = { show: db.prepare('SELECT * FROM shows WHERE id = ?'), open: db.prepare('SELECT * FROM openings WHERE id = ?') };

  /**
   * 글에 적은 것(told) 하나에서 바뀐 것. 없거나, 아직 믿을 수 없으면 null
   * 취소를 알린 것은 표시(said)만 하고 남겨 둔다. 미룬 공연의 새 날짜가 나오면 그것도 알린다.
   */
  const newsOf = ({ said, ...told }) => {
    if (told.until <= stamp(now)) return null;
    const cancel = off.get(told.id);
    if (cancel) return cancel.how === said ? null : { ...told, cancel, next: { ...told, said: cancel.how } };
    const row = find[told.kind].get(told.id);
    if (!row || stopped.has(told.id)) return null;
    const facts = FACTS[told.kind](row);
    const changes = changesOf(told.facts, facts);
    const next = Object.fromEntries(Object.keys(told.facts).map((fact) => [fact, facts[fact] || told.facts[fact]]));
    return changes.length ? { ...told, changes, next: { ...told, title: row.title, until: UNTIL[told.kind](row), facts: next } } : null;
  };

  for (const post of db.prepare("SELECT * FROM posts WHERE facts <> '[]'").all()) {
    const places = sentTo(post);
    if (!places.length) continue;
    const [facts, fixes] = [JSON.parse(post.facts), JSON.parse(post.fixes)];
    const missed = missedAt(places, fixes);
    const news = facts.map(newsOf).filter(Boolean);
    if (!news.length && !missed.length) continue;
    const { text, shown } = news.length ? composeFix(news) : { shown: [] };
    const told = new Map(shown.map((item) => [item.id, item]));
    const until = shown.flatMap(({ until: old, next }) => [old, next.until]).sort().at(-1);
    update(db, post.id, {
      facts: facts.map((t) => told.get(t.id)?.next ?? t),
      fixes: [...fixes, ...missed, ...(text ? places.map((place) => ({ place, at: stamp(now), text, until, id: null })) : [])],
    });
  }
});

/** 아직 달지 않은 댓글들. 공연이 이미 지났으면 늦게 달지 않는다. */
const waiting = (db, now) => db.prepare("SELECT * FROM posts WHERE fixes <> '[]' ORDER BY id").all()
  .flatMap((post) => JSON.parse(post.fixes).map((fix, at) => ({ post, fix, at })))
  .filter(({ fix }) => !fix.id && fix.until > stamp(now) && !(fix.taken > stamp(new Date(now.getTime() - STALE_MINUTES * 60000))));

/** 댓글 하나(at번째)를 고쳐 적는다. 보내는 동안 다른 실행이 댓글을 더했을 수 있어서 다시 읽고 고친다. */
function note(db, id, at, patch) {
  const fixes = JSON.parse(db.prepare('SELECT fixes FROM posts WHERE id = ?').get(id).fixes);
  update(db, id, { fixes: fixes.with(at, { ...fixes[at], ...patch }) });
}

/** 써 둔 댓글을 그 글에 단다. 안 올라간 것은 남겨 두었다가 다음에 프로그램이 깨어날 때 다시 단다. */
export async function sendFixes({ db, secrets, log, now, deps: { publisher = connectX, threads = connectThreads } = {} }) {
  const open = { x: publisher, threads };
  const down = new Set(); // 이번에 답하지 않은 곳. 거기 달 댓글마다 오래 기다리지 않고 다음으로 미룬다.
  for (const { post: { id, account: owner, mode }, fix: { place = 'x' }, at } of waiting(db, now())) {
    const account = getAccount(db, owner);
    if (!account || account.resting || down.has(place) || (mode === 'live' && (account.mode !== 'live' || !account[place]))) continue;
    const job = transaction(db, () => {
      const found = waiting(db, now()).find((w) => w.post.id === id && w.at === at);
      if (found) note(db, id, at, { taken: stamp(now()) });
      return found;
    });
    if (!job) continue; // 그사이 다른 실행이 맡았다.
    const { post, fix } = job;
    const save = (patch) => transaction(db, () => note(db, id, at, patch));
    const connected = mode === 'live' ? open[place](rulesOf(db, account), secrets()) : testPublisher;
    try {
      const message = { text: fix.text, replyTo: CHANNELS[place].read(post).main, parent: post.main_text };
      const sent = await send({ publisher: connected, account: account[place], message, name: `fix-${id}-${at}`, key: fix.key ?? null, remember: (key) => save({ key }) });
      save({ id: sent, key: null, taken: null, error: null });
      db.prepare('UPDATE posts SET cost = cost + ? WHERE id = ?').run(connected.price?.plain ?? 0, id);
      log(`${post.slot} ${account.name} (바뀐 일정 알리기) posted`);
    } catch (error) {
      save({ taken: null, error: error.message });
      if (error.reconnect) saveAccount(db, account.id, { [place]: null });
      log(`${post.slot} ${account.name} (바뀐 일정 알리기) failed - ${error.message}`);
      if (error.retry) down.add(place);
    } finally {
      await connected.close?.();
    }
  }
}
