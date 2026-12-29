// 프로그램이 깨어날 때마다 하는 일. 계정을 차례로 돌며 올릴 차례인 글을 올리고, 댓글만 빠진 글에 댓글을 마저 단다.
// 마지막으로, 이미 올린 글의 일정이 바뀌었으면 그 글에 댓글로 알린다.
import { getAccount, loadAccounts, rulesOf } from './accounts.js';
import { getSettings } from './db.js';
import { sendFixes, writeFixes } from './fixes.js';
import { dropOldPins } from './pins.js';
import { refresh, runSlot } from './pipeline.js';
import { nextWork } from './schedule.js';

const WHY = { time: '정해진 시각', missed: '못 올린 글', extra: '더 올리는 글' };

/**
 * 한 계정은 한 번에 글을 하나만 올린다. 알릴 것이 없어서 쉰 시각은 지나가고 다음 차례를 본다.
 * secrets는 저장해 둔 키를 읽는 함수. 앞 계정을 올리는 동안 바뀌었을 수 있어서 계정과 키를 그때마다 다시 읽는다.
 * 글이나 댓글이 실패한 것을 돌려준다. 하나도 없으면 빈 목록
 */
export async function runRound({ db, secrets, log, now = () => new Date(), ...options }) {
  const tried = new Set();
  let hurry = false; // 인터넷이 끊겼을 때 계정마다 오래 기다리지 않게, 한 번 겪은 뒤로는 바로 넘어간다.
  const failures = [];

  const run = async (account, slot, why, extra = false) => {
    const { result, error, again } = await runSlot({ db, secrets: secrets(), account: account.id, slot, extra, now, ...options, ...(hurry && { delays: [] }) });
    tried.add(`${account.id} ${slot}`);
    if (error?.retry) hurry = true;
    if (error) failures.push({ account: account.name, mode: account.mode, result, error, again });
    log([slot, account.name, `(${why})`, result, error && `- ${error.message}`, error?.detail].filter(Boolean).join(' '));
    return result;
  };

  for (const { id } of loadAccounts(db)) {
    for (let result = 'rested'; result === 'rested';) {
      const account = getAccount(db, id);
      const work = account && nextWork(db, rulesOf(db, account), now());
      if (!work) break;
      result = await run(account, work.slot, WHY[work.why], work.why === 'extra');
    }
  }

  // 글만 올라가고 댓글이 빠진 것이 있으면 하루 안에는 다시 단다. 그사이 시험 모드로 바꿨으면 달지 않는다.
  const since = new Date(now().getTime() - 24 * 3600000).toISOString();
  for (const post of db.prepare("SELECT account, slot, mode FROM posts WHERE status = 'reply_failed' AND COALESCE(posted_at, created_at) > ?").all(since)) {
    const account = getAccount(db, post.account);
    if (account?.mode === post.mode && !account.resting && !tried.has(`${post.account} ${post.slot}`)) await run(account, post.slot, '댓글 다시 시도');
  }

  if (!tried.size) log('올릴 차례가 아니에요.');
  // 지난번에 일정을 받지 못했으면 올릴 글이 없어도 다시 받는다.
  if (getSettings(db).collect.kopis?.ok === false) await refresh({ db, secrets: secrets(), now: now(), collectFn: options.deps?.collect });
  writeFixes(db, now());
  await sendFixes({ db, secrets, log, now, deps: options.deps });
  dropOldPins(db, now());
  return failures;
}
