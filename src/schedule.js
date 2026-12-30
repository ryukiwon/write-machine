// 매일 정해진 시각의 실행은 Windows 작업 스케줄러가 맡는다. 대시보드를 닫아 두어도 글이 올라간다.
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { channelsOf } from './channels.js';
import { SENT, UNSURE } from './db.js';
import { powershell, quote } from './powershell.js';
import { addDays, fromKst, kst, stamp } from './time.js';

const TASK_NAME = 'WriteMachine';
/** 못 올린 글과 새 소식을 챙기는 작업. 이 작업은 잠든 PC를 깨우지 않는다. */
const CHECK_NAME = `${TASK_NAME} check`;
const CHECK_AFTER_HOURS = [1, 3];
const OPEN_HOURS = [9, 22]; // 정해진 시각이 아닌 글은 이 사이에만 올린다.
const MAKE_UP_DAYS = 7;
const LATE_MINUTES = 5; // 앞 글을 올리는 데 걸린 몇 분은 사이 시간에서 봐준다.

// 아래에서 rules는 계정 하나의 규칙(accounts.js의 rulesOf)이다. 알릴 소식이 없어서 쉰 시각(rested)도 끝난 것으로 본다.

/** 시험 모드로 바꾼 계정에서는, 전에 실제로 올렸거나 올라갔을 수 있는 글을 이어서 올리지 않는다. 앞에 계정의 지금 모드를 넣는다. */
const LEFT_ALONE = `(? = 'test' AND mode = 'live' AND ${SENT})`;

/** 오늘 이미 지난 게시 시각 가운데 가장 최근 것. 아직 안 올렸을 때만 돌려준다. */
export function dueSlot(db, { id, mode, times, startedAt }, now = new Date()) {
  const { date, time } = kst(now);
  const passed = [...times].sort().filter((t) => t <= time).at(-1);
  if (!passed) return null;
  const slot = `${date} ${passed}`;
  if (startedAt && slot <= startedAt) return null;
  const done = db.prepare(`SELECT 1 FROM posts WHERE account = ? AND slot = ? AND (status IN ('posted', 'rested') OR ${LEFT_ALONE})`).get(id, slot, mode);
  return done ? null : slot;
}

/** 지난 7일 동안 못 올린 정해진 시각. 실패를 되풀이하는 글 하나에 막히지 않게, 오래 손대지 않은 것부터 */
export function missedSlots(db, { id, mode, times, startedAt }, now = new Date()) {
  if (!startedAt) return [];
  const { date, time } = kst(now);
  const rows = new Map(db.prepare(`SELECT slot, CASE WHEN ${LEFT_ALONE} THEN 'left' ELSE status END status, updated_at FROM posts WHERE account = ? AND slot > ?`)
    .all(mode, id, addDays(date, -MAKE_UP_DAYS)).map((r) => [r.slot, r]));
  const tried = (slot) => rows.get(slot)?.updated_at ?? '';
  return Array.from({ length: MAKE_UP_DAYS + 1 }, (_, i) => addDays(date, i - MAKE_UP_DAYS))
    .flatMap((day) => [...times].sort().map((t) => `${day} ${t}`))
    .filter((slot) => slot > startedAt && slot <= `${date} ${time}` && ['failed', undefined].includes(rows.get(slot)?.status))
    .sort((a, b) => tried(a).localeCompare(tried(b)));
}

const minutes = (from, to) => (fromKst(to) - fromKst(from)) / 60000;

/**
 * 정해진 시각 말고 지금 글을 하나 더 올려도 되는지. sent는 지금까지 올린 글의 시각들.
 * 하루 최대 개수와 앞뒤 글과의 사이를 지킨다. spread면 하루에 고르게 퍼지도록 사이를 더 둔다.
 */
export function hasRoom({ times, dailyMax }, sent, now, { spread = false } = {}) {
  const at = stamp(now);
  const [date, time] = at.split(' ');
  const [from, to] = OPEN_HOURS.map((h) => `${String(h).padStart(2, '0')}:00`);
  if (time < from || time > to) return false;
  const most = Math.max(dailyMax, times.length);
  const later = times.filter((t) => t > time).sort();
  const gap = spread ? Math.max(60, Math.floor(((OPEN_HOURS[1] - OPEN_HOURS[0]) * 60) / most)) : 60;
  const last = [...sent].sort().at(-1);
  return sent.filter((s) => s.startsWith(date)).length + later.length < most
    && (!last || minutes(last, at) >= gap - LATE_MINUTES)
    && (!later.length || minutes(at, `${date} ${later[0]}`) >= 60 - LATE_MINUTES);
}

/** 이 계정이 지금 모드로 올린 글의 시각들 */
const sentTimes = (db, { id, mode }) => db.prepare(`SELECT COALESCE(posted_at, created_at) at FROM posts
  WHERE account = ? AND mode = ? AND ${SENT} ORDER BY at DESC LIMIT 50`).all(id, mode).map(({ at }) => stamp(new Date(at)));

/** 보내다 끊겨서 올라갔는지 모르는 글. 정해진 시각의 글이 아니어도, 며칠이 지났어도 올라갔는지 확인한다. */
const unsureSlot = (db, { id, mode }, now) => db.prepare(`SELECT slot FROM posts
  WHERE account = ? AND mode = ? AND status = 'failed' AND ${UNSURE} AND slot > ? ORDER BY updated_at`).get(id, mode, addDays(kst(now).date, -MAKE_UP_DAYS))?.slot;

/** 이 계정이 지금 올릴 차례인 글. 정해진 시각(time), 못 올린 글(missed), 더 올리는 글(extra) 순서로 본다. 없으면 null */
export function nextWork(db, rules, now = new Date()) {
  if (rules.resting) return null;
  const due = dueSlot(db, rules, now);
  if (due) return { slot: due, why: 'time' };
  if (rules.mode === 'live' && !channelsOf(rules).length) return null; // 연결이 풀린 채로 시간마다 두드리지 않는다.
  const sent = sentTimes(db, rules);
  if (hasRoom(rules, sent, now)) {
    const unsure = unsureSlot(db, rules, now);
    if (unsure) return { slot: unsure, why: rules.times.includes(unsure.slice(11)) ? 'missed' : 'extra' };
    const [missed] = rules.makeUp ? missedSlots(db, rules, now) : [];
    if (missed) return { slot: missed, why: 'missed' };
  }
  if (!rules.extra || !hasRoom(rules, sent, now, { spread: true })) return null;
  // 오늘 더 올리다 실패한 글이 있으면 그 글부터 다시 올린다.
  const failed = db.prepare("SELECT slot FROM posts WHERE account = ? AND mode = ? AND status = 'failed' AND slot > ? AND length(slot) = 16 ORDER BY slot").all(rules.id, rules.mode, kst(now).date)
    .find(({ slot }) => !rules.times.includes(slot.slice(11)));
  return { slot: failed?.slot ?? stamp(now), why: 'extra' };
}

/**
 * 정해진 시각 말고 프로그램을 깨워 볼 시각. times는 모든 계정의 게시 시각이다. 게시 시각에서 1시간, 3시간 뒤에 실패한 글을 챙긴다. 자정을 넘기면 다른 날 글이 되므로 뺀다.
 * 못 올린 글이나 새 소식을 더 올리려면 낮 동안 한 시간마다 본다.
 */
export function checkTimes({ times, extra, makeUp }) {
  const at = (hour, time) => `${String(hour).padStart(2, '0')}${time.slice(2)}`;
  const [from, to] = OPEN_HOURS;
  const all = times.flatMap((t) => CHECK_AFTER_HOURS.map((h) => at(Number(t.slice(0, 2)) + h, t)));
  if (extra || makeUp) for (let hour = from; hour <= to; hour += 1) all.push(at(hour, [...times].sort()[0]));
  return [...new Set(all)].filter((t) => t < '24:00' && !times.includes(t)).sort();
}

function taskScript(times, { wake = true, node = process.execPath, root = fileURLToPath(new URL('..', import.meta.url)) } = {}) {
  const cli = join(root, 'src', 'cli.js');
  return [
    `$action = New-ScheduledTaskAction -Execute "$env:SystemRoot\\System32\\conhost.exe" -Argument ${quote(`--headless "${node}" "${cli}" run`)} -WorkingDirectory ${quote(root.replace(/\\$/, ''))}`,
    `$triggers = @(${times.map((t) => `(New-ScheduledTaskTrigger -Daily -At ${quote(t)})`).join(', ')})`,
    `$settings = New-ScheduledTaskSettingsSet -StartWhenAvailable${wake ? ' -WakeToRun' : ''} -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -MultipleInstances IgnoreNew -ExecutionTimeLimit (New-TimeSpan -Hours 1)`,
  ].join('\n');
}

const register = (name, times, wake, about) => `${taskScript(times, { wake })}
Register-ScheduledTask -TaskName ${quote(name)} -Action $action -Trigger $triggers -Settings $settings -Description ${quote(about)} -Force | Out-Null`;
const remove = (name) => `if (Get-ScheduledTask -TaskName ${quote(name)} -ErrorAction SilentlyContinue) { Unregister-ScheduledTask -TaskName ${quote(name)} -Confirm:$false }`;

export async function turnOn(clock) {
  const checks = checkTimes(clock);
  await powershell([
    register(TASK_NAME, clock.times, true, '공연 일정 글을 정해진 시각에 올립니다.'),
    checks.length ? register(CHECK_NAME, checks, false, '못 올린 글과 새 소식이 있으면 올립니다.') : remove(CHECK_NAME),
  ].join('\n'));
}

export async function turnOff() {
  await powershell([remove(TASK_NAME), remove(CHECK_NAME)].join('\n'));
}

/** Windows에 맡겨 둔 시각들. { times, checks }이고, 자동 게시가 꺼져 있으면 null */
export async function registered() {
  const read = (name) => `$task = Get-ScheduledTask -TaskName ${quote(name)} -ErrorAction SilentlyContinue
if ($task -and $task.State -ne 'Disabled') { ($task.Triggers | ForEach-Object { $_.StartBoundary.Substring(11, 5) }) -join ',' } else { '-' }`;
  const answer = await powershell(`${read(TASK_NAME)}\n${read(CHECK_NAME)}\nexit 0`);
  const [times, checks] = answer.split(/\r?\n/).map((line) => line.split(',').map((t) => t.trim()).filter((t) => t !== '-').sort());
  return times.length ? { times, checks } : null;
}
