// 이 PC에서만 열리는 대시보드 서버. 실행: node src/server.js [--open]
import { execFile } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { extname, join as pathOf } from 'node:path';
import { MOST_ACCOUNTS, allTimes, getAccount, loadAccounts, putAccount, removeAccount, saveAccount } from './accounts.js';
import { classify, loadArtists } from './artists.js';
import { CARDS, cardHtml } from './card.js';
import { channelsOf } from './channels.js';
import { answerTo, takeBack } from './checks.js';
import { collect, rematch } from './collect.js';
import { getSettings, openDb, saveSettings } from './db.js';
import { UserError, need } from './errors.js';
import { CATEGORIES } from './genres.js';
import { closeStopped, runSlot } from './pipeline.js';
import { unhide } from './pins.js';
import { apiFor, connectThreads, local } from './platforms/connect.js';
import { pictureHost } from './platforms/host.js';
import { askThreads, finishThreads } from './platforms/threads.js';
import { askPermission, connectAccount } from './platforms/x.js';
import { addLink, checkCoupang, toMyLink } from './products.js';
import { checkTimes, registered, turnOff, turnOn } from './schedule.js';
import { filledGroups, KEY_GROUPS, loadSecrets, saveSecrets, saveThreadsToken, saveXToken } from './secrets.js';
import { coupangLink } from './shops/coupang.js';
import { createToss, myAddress } from './shops/toss.js';
import { checkKey } from './sources/kopis.js';
import { PLACES } from './sources/sites.js';
import { readState, retryPlan } from './state.js';
import { squeeze } from './text.js';
import { hoursSince, kst, stamp } from './time.js';
import { backToRule, cardAt, chooseFor, editFor, hideAt, moveTo, postNow, restAt, topicChoices, writeFor } from './upcoming.js';

const PORT = Number(process.env.PORT) || 4310;
const HOSTS = new Set([`127.0.0.1:${PORT}`, `localhost:${PORT}`]);
const CALLBACK = `http://127.0.0.1:${PORT}/x/callback`;
const PUBLIC = new URL('../public/', import.meta.url);
const SHARED = new Set(['text.js']); // 글자 수를 세는 규칙은 화면도 서버와 같은 것을 쓴다.
const TYPES = { '.html': 'text/html', '.css': 'text/css', '.js': 'text/javascript', '.svg': 'image/svg+xml' };
const CSP = "default-src 'self'; style-src 'self' https://cdn.jsdelivr.net; font-src https://cdn.jsdelivr.net; img-src 'self' data:; base-uri 'none'; form-action 'self'; frame-ancestors 'none'";
const MOST_TIMES = 6;
const MOST_A_DAY = 10;
const REFRESH_HOURS = 6;
const APPROVE_WITHIN = 10 * 60000;
const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;

const db = openDb();
closeStopped(db);
rematch(db);
let windows = null; // Windows에 맡겨 둔 시각들
let checked = false; // 그 시각들을 한 번이라도 읽었는지
let collecting = null;
let signIn = { account: null, note: '', error: '' }; // X 연결이 어디까지 됐는지. note는 연결하는 동안 보여 줄 말
let asked = null; // X에 승인을 부탁해 둔 것. 돌아온 답이 이것과 맞을 때만 받는다.
let askedThreads = null; // Threads에 승인을 부탁해 둔 것 { account, state }

/* ---------- 자동 게시 ---------- */

async function refreshAutomation() {
  try {
    windows = await registered();
    checked = true;
  } catch {
    checked = false;
  }
}

function clockNow() {
  const { extra, makeUp } = getSettings(db);
  return { times: allTimes(loadAccounts(db)), extra, makeUp };
}

/** stale은 켜져 있지만 Windows에 맡긴 시각이 지금 설정과 다를 때. 다시 맡겨야 새 설정대로 움직인다. */
function automationNow() {
  const clock = clockNow();
  const wanted = JSON.stringify({ times: clock.times, checks: checkTimes(clock) });
  return { on: Boolean(windows), known: checked, stale: Boolean(windows) && JSON.stringify(windows) !== wanted };
}

/** Windows에 지금 설정대로 시각을 맡긴다. */
async function handOver() {
  await turnOn(clockNow());
  await refreshAutomation();
}
const keepUp = async () => { if (automationNow().stale) await handOver(); };

/* ---------- 계정과 연결 ---------- */

function accountOf(id) {
  const account = getAccount(db, id);
  need(account, '계정을 찾지 못했어요. 화면을 새로 고쳐 주세요.');
  return account;
}

const notPosting = () => need(!db.prepare("SELECT 1 FROM posts WHERE status = 'running'").get(), '지금 올리는 중인 글이 있어요. 끝난 뒤에 다시 눌러 주세요.');
const canPost = (account) => need(channelsOf(account).length, `먼저 설정에서 ‘${account.name}’ 계정을 X나 Threads에 연결해 주세요.`);

/** X나 Threads 계정 하나는 한 계정에만 연결한다. */
function onlyHere(id, place, name, user) {
  const twin = loadAccounts(db).find((a) => a.id !== id && a[place]?.id === user.id);
  need(!twin, `@${user.username} 계정은 이미 ‘${twin?.name}’에 연결돼 있어요. ${name}에서 다른 계정으로 로그인한 뒤 다시 연결해 주세요.`);
}

/** token은 공식 API로 연결할 때만 있다. */
function join(id, via, x, token = null) {
  onlyHere(id, 'x', 'X', x);
  saveAccount(db, id, { via, x });
  saveXToken(id, token);
}

/** X에서 승인하고 돌아온 답을 확인하고, 다음부터 공식 API로 올린다. */
async function finishConnect(params) {
  const mine = asked && params.get('state') === asked.state && Date.now() < asked.until;
  const id = mine ? asked.account : signIn.account;
  try {
    need(mine, '연결하던 시간이 지났어요. 계정의 ‘공식 API로 연결’을 다시 눌러 주세요.');
    const { verifier } = asked;
    asked = null;
    need(params.get('code'), 'X에서 앱을 승인하지 않아서 연결하지 않았어요.');
    const { token, x } = await connectAccount(loadSecrets(), { code: params.get('code'), verifier, back: CALLBACK });
    accountOf(id);
    join(id, 'api', x, token);
    signIn = { account: null, note: '', error: '' };
  } catch (error) {
    if (!isKnown(error)) console.error(error);
    signIn = { account: id, note: '', error: error.message };
  }
  return id;
}

/** 연결한 곳이 하나도 남지 않으면 시험 모드로 바꾼다. */
function disconnect(id, place = 'x') {
  const others = channelsOf(accountOf(id)).filter((one) => one !== place);
  saveAccount(db, id, { [place]: null, ...(!others.length && { mode: 'test' }) });
  (place === 'x' ? saveXToken : saveThreadsToken)(id, null);
}

/** 연결한 곳마다 지금도 그 계정으로 들어가지는지 본다. 풀린 곳은 연결을 끊는다. */
async function checkPlaces(account, secrets) {
  const open = { x: () => account.via === 'api' && apiFor(account.id, secrets).me(), threads: () => connectThreads(account, secrets).me() };
  for (const place of channelsOf(account)) {
    try {
      await open[place]();
    } catch (error) {
      if (error.reconnect) saveAccount(db, account.id, { [place]: null });
      throw error;
    }
  }
}

/* ---------- 화면에서 누르는 것들 ---------- */

/** 받지 않기로 한 곳의 티켓 소식은 글에도 쓰지 않는다. */
function forgetSite(id) {
  db.prepare('DELETE FROM openings WHERE site = ? AND manual = 0').run(PLACES[id].name);
  const { [id]: _, ...rest } = getSettings(db).collect;
  saveSettings(db, { collect: rest });
}

/** 일반 상품 주소를 내 링크로 바꿔 줄 곳. 키를 넣어 둔 곳만 들어간다. */
function linkMakers() {
  const secrets = loadSecrets();
  const filled = filledGroups(secrets);
  return {
    coupang: filled.coupang && ((url) => coupangLink(db, url, { keys: secrets })),
    toss: filled.toss && ((tacaId) => createToss(secrets, { save: saveSecrets }).link(tacaId)),
  };
}

const start = (account, slot) => { runSlot({ db, secrets: loadSecrets(), account, slot }).catch((error) => console.error(error)); };
const place = ({ account, slot, ...more }) => ({ account: Number(account), slot: String(slot), ...more });
const upcoming = () => ({ clock: windows });

const actions = {
  /** 모든 계정이 함께 쓰는 설정 */
  async settings(body) {
    const patch = {};
    for (const name of ['extra', 'makeUp', 'talk', 'pictures']) if (name in body) patch[name] = Boolean(body[name]);
    if ('dailyMax' in body) {
      const least = Math.max(...loadAccounts(db).map((a) => a.times.length));
      need(Number.isInteger(body.dailyMax) && body.dailyMax >= least && body.dailyMax <= MOST_A_DAY, `하루 최대 개수는 ${least}~${MOST_A_DAY}개로 정해 주세요.`);
      patch.dailyMax = body.dailyMax;
    }
    if (body.sites) {
      need(Array.isArray(body.sites) && body.sites.every((id) => id in PLACES), '소식을 받을 곳을 확인해 주세요.');
      patch.sitesOff = Object.keys(PLACES).filter((id) => !body.sites.includes(id));
    }
    saveSettings(db, patch);
    for (const id of patch.sitesOff ?? []) forgetSite(id);
    await keepUp();
  },

  /** id가 없으면 새 계정. 고른 장르를 맡고 있던 계정에서는 그 장르가 빠진다. */
  async 'accounts/save'({ id, name, categories, times }) {
    if (id) accountOf(id);
    const others = loadAccounts(db).filter((a) => a.id !== Number(id));
    need(id || others.length < MOST_ACCOUNTS, `X는 한 사람이 계정을 ${MOST_ACCOUNTS}개까지만 운영할 수 있게 해요.`);
    const clean = squeeze(name);
    need(clean && clean.length <= 20, '계정 이름을 20자 안으로 적어 주세요.');
    need(!others.some((a) => a.name === clean), '이름이 같은 계정이 이미 있어요.');
    need(Array.isArray(times) && times.length >= 1 && times.length <= MOST_TIMES, `게시 시각은 하루 1~${MOST_TIMES}개까지 정할 수 있어요.`);
    need(times.every((t) => /^([01]\d|2[0-3]):[0-5]\d$/.test(t)), '게시 시각을 확인해 주세요.');
    need(Array.isArray(categories) && categories.length && categories.every((c) => Object.hasOwn(CATEGORIES, c)), '장르를 하나 이상 골라 주세요.');
    const emptied = others.find((a) => a.categories.length && a.categories.every((c) => categories.includes(c)));
    need(!emptied, `‘${emptied?.name}’ 계정에 남는 장르가 없어요. 그 계정에 다른 장르를 먼저 맡기거나 계정을 지워 주세요.`);
    const saved = putAccount(db, { id: id && Number(id), name: clean, categories, times });
    await keepUp();
    return { saved };
  },

  async 'accounts/mode'({ id, mode }) {
    const account = accountOf(id);
    need(['test', 'live'].includes(mode), '올리는 방식을 확인해 주세요.');
    if (mode === 'live') {
      const secrets = loadSecrets();
      need(filledGroups(secrets).kopis, '실제로 올리려면 먼저 KOPIS 키를 넣어 주세요. 예시 공연은 게시하지 않아요.');
      canPost(account);
      await checkPlaces(account, secrets);
    }
    // 실제 게시로 바꾸기 전의 글은 뒤늦게 이어서 올리지 않는다.
    if (mode !== account.mode) saveAccount(db, account.id, { mode, ...(mode === 'live' && { startedAt: stamp() }) });
  },

  async 'accounts/rest'({ id, resting }) {
    const account = accountOf(id);
    const others = loadAccounts(db).some((a) => a.id !== account.id && !a.resting);
    need(!resting || !windows || others, '올리는 계정이 하나는 있어야 해요. 모두 멈추려면 자동 게시를 꺼 주세요.');
    saveAccount(db, account.id, { resting: Boolean(resting), ...(!resting && { startedAt: stamp() }) });
    await keepUp();
  },

  async 'accounts/remove'({ id }) {
    const account = accountOf(id);
    const others = loadAccounts(db).filter((a) => a.id !== account.id);
    need(others.some((a) => !a.resting), '올리는 계정이 하나는 남아 있어야 해요.');
    need(signIn.account !== account.id || !signIn.note, '이 계정을 X에 연결하는 중이에요. 연결을 마친 뒤에 다시 눌러 주세요.');
    notPosting();
    removeAccount(db, account.id);
    saveXToken(account.id, null);
    saveThreadsToken(account.id, null);
    local?.forget(account.id);
    await keepUp();
  },

  async keys(body) {
    const patch = Object.fromEntries(Object.entries(body).map(([name, value]) => [name, String(value).trim()]).filter(([, value]) => value));
    const groups = Object.keys(KEY_GROUPS).filter((group) => KEY_GROUPS[group].some((name) => name in patch));
    const before = loadSecrets();
    const secrets = { ...before, ...patch };
    const filled = filledGroups(secrets);
    need(groups.length && groups.every((group) => filled[group]), '빈칸 없이 모두 넣어 주세요.');
    // 맞는 키인지 먼저 확인하고, 맞을 때만 저장한다. X와 Threads 앱의 키는 계정을 연결할 때 그쪽에서 확인한다.
    if (groups.includes('kopis')) await checkKey(secrets.kopisKey, kst().date);
    if (groups.includes('coupang')) await checkCoupang(db, secrets);
    if (groups.includes('toss')) {
      need(UUID.test(secrets.tossPublisherId), '회원 연동 ID가 아니에요. 토스 쉐어링크의 연동 → API 키 발급에서 다시 복사해 주세요.');
      await createToss({ ...secrets, tossToken: null }, { save: (token) => Object.assign(patch, token) }).check();
    }
    if (groups.includes('threads')) {
      need(/^\d+$/.test(secrets.threadsAppId), 'Threads 앱 ID는 숫자로만 돼 있어요. 다시 복사해 주세요.');
      need(URL.canParse(secrets.threadsBack) && /^https:\/\/(?!localhost\b)/.test(secrets.threadsBack), '돌아올 주소는 https로 시작해야 하고, localhost는 쓸 수 없어요.');
    }
    if (groups.includes('storage')) {
      need(/^https:\/\/[\w-]+\.supabase\.co\/?$/.test(secrets.supabaseUrl), '프로젝트 주소는 https://…supabase.co 모양이에요. 다시 복사해 주세요.');
      await pictureHost(secrets).ready();
    }
    if (groups.includes('x')) {
      patch.xClientSecret ??= ''; // 앱을 바꾸면 전에 쓰던 비밀 값도 버린다.
      if (before.xClientId && before.xClientId !== patch.xClientId) for (const a of loadAccounts(db)) if (a.via === 'api') disconnect(a.id);
    }
    saveSecrets(patch);
    if (groups.includes('kopis')) actions.collect();
  },

  'my-ip': async () => ({ myIp: await myAddress() }),

  /** 공식 API로 연결한다. 화면이 이 주소로 옮겨 가고, 승인하면 CALLBACK으로 돌아온다. */
  'x/connect'({ account: id }) {
    const account = accountOf(id);
    const secrets = loadSecrets();
    need(filledGroups(secrets).x, '먼저 X 앱의 Client ID를 넣어 주세요.');
    const { url, ...rest } = askPermission(secrets, CALLBACK);
    asked = { ...rest, account: account.id, until: Date.now() + APPROVE_WITHIN };
    signIn = { account: account.id, note: '', error: '' };
    return { url };
  },
  'x/disconnect'({ account: id }) {
    const account = accountOf(id);
    notPosting();
    disconnect(account.id);
    if (account.via === 'local') local?.forget(account.id);
  },

  /** Threads의 승인 화면을 여는 주소. 승인하면 나온 주소를 사람이 붙여 넣고 threads/connect로 보낸다. */
  'threads/ask'({ account: id }) {
    const account = accountOf(id);
    const secrets = loadSecrets();
    need(filledGroups(secrets).threads, '먼저 Threads 앱의 값을 넣어 주세요.');
    const { state, url } = askThreads(secrets);
    askedThreads = { account: account.id, state };
    return { url };
  },
  async 'threads/connect'({ account: id, pasted }) {
    const account = accountOf(id);
    const text = squeeze(pasted);
    need(text, '승인한 뒤 주소창에 나온 주소를 붙여 넣어 주세요.');
    const { token, threads } = await finishThreads(loadSecrets(), text, { state: askedThreads?.account === account.id ? askedThreads.state : null });
    onlyHere(account.id, 'threads', 'Threads', threads);
    saveThreadsToken(account.id, token);
    saveAccount(db, account.id, { threads });
    askedThreads = null;
  },
  'threads/disconnect'({ account: id }) {
    notPosting();
    disconnect(accountOf(id).id, 'threads');
  },

  collect() {
    collecting ??= collect({ db, secrets: loadSecrets() }).finally(() => { collecting = null; });
  },

  /** 지금 올리면 나갈 글을 보여 주고, 올린다. */
  preview: ({ account: id }) => ({ preview: postNow(db, accountOf(id).id) }),
  run({ account: id }) {
    const account = accountOf(id);
    notPosting();
    if (account.mode === 'live') canPost(account);
    need(postNow(db, account.id), `지금은 ‘${account.name}’ 계정에 알릴 소식이 없어요.`);
    start(account.id, `${stamp()} 수동`);
  },
  retry({ id }) {
    const post = db.prepare("SELECT * FROM posts WHERE id = ? AND status IN ('failed', 'reply_failed')").get(Number(id));
    need(post, '다시 시도할 글을 찾지 못했어요.');
    const account = getAccount(db, post.account);
    need(account, '지운 계정의 글이라 다시 올릴 수 없어요.');
    notPosting();
    if (retryPlan(post, account).goesLive) canPost(account);
    start(account.id, post.slot);
  },

  /* 업로드 예정에서 미리 정하는 것들 */
  'plan/options': (body) => ({ options: topicChoices(db, place(body), upcoming()) }),
  'plan/choose': (body) => { chooseFor(db, place(body)); },
  'plan/edit': (body) => { editFor(db, place(body), upcoming()); },
  'plan/write': (body) => { writeFor(db, place(body)); },
  'plan/rest': (body) => { restAt(db, place(body)); },
  'plan/clear': (body) => { backToRule(db, place(body)); },
  'plan/move': (body) => ({ moved: moveTo(db, place(body), upcoming()) }),
  'plan/hide': (body) => { hideAt(db, place(body), upcoming()); },
  'plan/unhide': ({ id }) => { unhide(db, Number(id)); },

  /* 확인 필요에서 대답한 것 */
  answer: ({ key, answer }) => { answerTo(db, { key: String(key), answer: String(answer) }); },
  'answer/undo': ({ key }) => { takeBack(db, key); },

  'links/add': async (body) => {
    const artist = String(body.artist ?? '').trim();
    need(!artist || loadArtists(db).some((a) => a.name === artist), `'${artist}'은(는) 아티스트 목록에 없어요. 목록에서 고르거나 비워 두세요.`);
    const account = body.account ? accountOf(body.account).id : null;
    addLink(db, { name: body.name, artist, account, ...await toMyLink(body.url, linkMakers()) });
  },
  'links/remove': ({ id }) => { db.prepare('DELETE FROM links WHERE id = ?').run(Number(id)); },

  'openings/add': ({ site, title, date, time, url }) => {
    const name = String(title ?? '').trim();
    need(name, '공연 제목을 적어 주세요.');
    need(/^\d{4}-\d{2}-\d{2}$/.test(date) && /^\d{2}:\d{2}$/.test(time), '티켓이 열리는 날짜와 시각을 정해 주세요.');
    need(`${date} ${time}` > stamp(), '이미 지난 시각이에요.');
    const artist = classify({ title: name }, loadArtists(db));
    need(artist, '제목에서 아는 아티스트나 장르를 찾지 못했어요. 아래에서 아티스트를 먼저 추가해 주세요.');
    db.prepare(`INSERT INTO openings (id, site, title, open_at, url, artist, category, manual, listed_at) VALUES (?, ?, ?, ?, ?, ?, ?, 1, ?)`)
      .run(`manual-${Date.now()}`, String(site), name, `${date} ${time}`, /^https:\/\//.test(url ?? '') ? url : null, artist.name, artist.category, new Date().toISOString());
  },
  'openings/remove': ({ id }) => { db.prepare('DELETE FROM openings WHERE id = ? AND manual = 1').run(String(id)); },

  'artists/add': ({ name, category, aliases }) => {
    const clean = String(name ?? '').trim();
    need(clean, '아티스트 이름을 적어 주세요.');
    need(Object.hasOwn(CATEGORIES, category ?? ''), '장르를 골라 주세요.');
    const list = String(aliases ?? '').split(',').map((a) => a.trim()).filter(Boolean);
    db.prepare('INSERT INTO artists (name, category, aliases) VALUES (?, ?, ?) ON CONFLICT(name) DO UPDATE SET category = excluded.category, aliases = excluded.aliases')
      .run(clean, category, JSON.stringify(list));
    rematch(db);
  },

  /** 이미 켜져 있을 때 다시 켜면 시각만 새로 맡긴다. 못 올린 글은 그대로 이어서 올린다. */
  async automation({ on }) {
    if (on) {
      need(clockNow().times.length, '모든 계정이 쉬고 있어요. 설정에서 올릴 계정을 먼저 켜 주세요.');
      if (!windows) for (const { id } of loadAccounts(db)) saveAccount(db, id, { startedAt: stamp() });
      await handOver();
    } else {
      await turnOff();
      await refreshAutomation();
    }
    const { on: now, stale } = automationNow();
    need(now === Boolean(on) && !stale, '작업 스케줄러 설정이 바뀌지 않았어요.');
  },
};

Object.assign(actions, local?.actions({ db, accountOf, join, notPosting, signIn: () => signIn, report: (next) => { signIn = next; } }));

/* ---------- 서버 ---------- */

function serveFile(path, res) {
  const name = path === '/' ? 'index.html' : path.slice(1);
  if (!/^[\w-]+\.(html|css|js|svg)$/.test(name)) return false;
  let body;
  try { body = readFileSync(new URL(name, SHARED.has(name) ? import.meta.url : PUBLIC)); } catch { return false; }
  res.writeHead(200, { 'Content-Type': `${TYPES[extname(name)]}; charset=utf-8`, 'Cache-Control': 'no-cache', 'Content-Security-Policy': CSP, 'X-Content-Type-Options': 'nosniff' });
  res.end(body);
  return true;
}

/** 올린 글의 그림 */
function servePicture(path, res) {
  const name = /^\/cards\/(\d+\.png)$/.exec(path)?.[1];
  let body;
  try { body = readFileSync(pathOf(CARDS, name)); } catch { return false; }
  res.writeHead(200, { 'Content-Type': 'image/png', 'Cache-Control': 'no-cache', 'X-Content-Type-Options': 'nosniff' });
  res.end(body);
  return true;
}

/** 앞으로 올릴 글의 그림. 이 화면 안에서만 열리고, 그림에 정해 둔 모양과 코드 말고는 아무것도 돌지 않는다. */
function serveCard(query, res) {
  const nonce = randomBytes(16).toString('base64');
  const html = cardHtml(cardAt(db, Object.fromEntries(query)), { nonce });
  res.writeHead(200, {
    'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff',
    'Content-Security-Policy': `default-src 'none'; style-src 'nonce-${nonce}' https://cdn.jsdelivr.net; font-src https://cdn.jsdelivr.net; script-src 'nonce-${nonce}'; base-uri 'none'; form-action 'none'; frame-ancestors 'self'`,
  });
  res.end(html);
}

async function readJson(req) {
  let text = '';
  for await (const chunk of req) {
    text += chunk;
    need(text.length < 100_000, '보낸 내용이 너무 길어요.');
  }
  return JSON.parse(text || '{}');
}

function isKnown(error) {
  return error instanceof UserError || error.name === 'RemoteError';
}

const look = () => readState(db, { automation: automationNow(), clock: windows, collecting: Boolean(collecting), signIn, callback: CALLBACK });

const server = createServer(async (req, res) => {
  const json = (status, data) => {
    res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
    res.end(JSON.stringify(data));
  };
  try {
    // 다른 웹사이트가 이 서버를 몰래 부르지 못하게 주소와 출처를 확인한다.
    if (!HOSTS.has(req.headers.host)) return json(403, { error: '허용되지 않은 주소예요.' });
    const { pathname, searchParams } = new URL(req.url, `http://${req.headers.host}`);
    if (req.method === 'GET') {
      if (pathname === '/api/state') return json(200, look());
      if (pathname === '/x/callback') {
        const id = await finishConnect(searchParams);
        res.writeHead(303, { Location: `/#settings/accounts/${id ?? ''}`, 'Referrer-Policy': 'no-referrer' });
        return res.end();
      }
      if (pathname === '/card') return serveCard(searchParams, res);
      return servePicture(pathname, res) || serveFile(pathname, res) || json(404, { error: '없는 주소예요.' });
    }
    const action = pathname.startsWith('/api/') && Object.hasOwn(actions, pathname.slice(5)) ? actions[pathname.slice(5)] : null;
    if (req.method !== 'POST' || !action) return json(404, { error: '없는 주소예요.' });
    if (req.headers.origin !== `http://${req.headers.host}` || !/^application\/json/.test(req.headers['content-type'] ?? '')) {
      return json(403, { error: '이 화면에서 보낸 요청만 받아요.' });
    }
    const answer = await action(await readJson(req));
    return json(200, { ...look(), ...answer });
  } catch (error) {
    const known = isKnown(error);
    if (!known) console.error(error);
    return json(known ? 400 : 500, { error: known ? error.message : `예상하지 못한 오류예요: ${error.message}` });
  }
});

const address = `http://127.0.0.1:${PORT}/`;
const openBrowser = () => { if (process.argv.includes('--open')) execFile('explorer.exe', [address]); };

server.on('error', (error) => {
  if (error.code === 'EADDRINUSE') {
    console.log(`이미 열려 있어요: ${address}`);
    openBrowser();
    return;
  }
  throw error;
});

server.listen(PORT, '127.0.0.1', () => {
  console.log(`대시보드: ${address}\n이 창을 닫으면 화면만 꺼져요. 자동 게시는 계속돼요.`);
  openBrowser();
  refreshAutomation();
  if (hoursSince(getSettings(db).collect.kopis?.at) >= REFRESH_HOURS) actions.collect();
});
