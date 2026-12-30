// 글이 안 올라갔을 때 Windows 알림을 띄운다. 대시보드를 열어 보지 않아도 알 수 있게 한다.
import { fileURLToPath } from 'node:url';
import { getSettings, saveSettings } from './db.js';
import { powershell, quote } from './powershell.js';
import { hoursSince } from './time.js';

const APP = 'WriteMachine';
const DASHBOARD = fileURLToPath(new URL('../대시보드 열기.cmd', import.meta.url));
const OLD_HOURS = 24; // 새 일정을 이만큼 받지 못하면 알린다. 사흘이 되면 실제 게시가 멈추기 전에 고칠 시간이 있어야 한다.

/**
 * 사람에게 알릴 말 { title, body }. 알릴 것이 없으면 null
 * failures는 이번 실행에서 실패한 글(round.js). 지난번에도 똑같이 실패한 글은 이미 알렸으니 뺀다.
 */
export function troubleNews(db, failures, now = new Date()) {
  const fresh = failures.filter((f) => !f.again);
  // 급한 것부터: 올라가지 않은 글, 댓글이나 한 곳이 빠진 글, 시험 글
  const [told] = [fresh.filter((f) => f.mode === 'live' && f.result === 'failed'), fresh.filter((f) => f.mode === 'live'), fresh].filter((list) => list.length);
  if (told) {
    const [{ account, mode, result, error }] = told;
    const names = told.map((f) => f.account);
    const what = names.length === 1 ? `‘${account}’ ${mode === 'live' ? '' : '시험 '}글` : `${mode === 'live' ? '' : '시험 '}글 ${names.length}개`;
    const [subject, object] = names.length === 1 ? ['이', '을'] : ['가', '를'];
    const missing = [...new Set(told.flatMap((f) => f.error.missing ?? []))].join(', '); // 한 곳에만 올라갔을 때 빠진 곳
    const title = mode !== 'live' ? `${what}${object} 만들지 못했어요` : result === 'failed' ? `${what}${subject} 올라가지 않았어요`
      : missing ? `${what}${subject} ${missing}에는 올라가지 않았어요` : `${what}에 댓글을 달지 못했어요`;
    const who = names.length === 1 ? '' : `${names.slice(0, 2).join(', ')}${names.length > 2 ? ` 외 ${names.length - 2}개 계정` : ''}. `;
    return { title, body: `${who}${error.message}${error.retry ? ' 나중에 다시 해 볼게요.' : ''}` };
  }
  const { collect: { kopis }, toldOld } = getSettings(db);
  if (kopis?.ok !== false || !kopis.at || kopis.at === toldOld || hoursSince(kopis.at, now) < OLD_HOURS) return null;
  saveSettings(db, { toldOld: kopis.at });
  return { title: '하루 넘게 새 공연 일정을 받지 못했어요', body: `${kopis.error} 사흘이 지나면 실제 글을 멈춰요.` };
}

const xml = (text) => text.replace(/\p{Cc}/gu, ' ').replace(/[<>&"']/g, (c) => `&#${c.codePointAt(0)};`);

/**
 * 알림 하나를 띄운다. 누르면 opens(파일)가 열린다. 전에 띄운 알림이 남아 있으면 그 자리를 바꾼다.
 * 알림에 보일 이름은 Windows의 이 사용자 설정(HKCU)에 적어 둔다.
 */
export async function toast({ title, body }, opens = DASHBOARD) {
  const texts = [title, body].map((text) => `<text>${xml(text)}</text>`).join('');
  // 한글을 %EB처럼 바꾼 주소는 Windows가 열지 못해서, 경로를 있는 그대로 적는다.
  const address = xml(`file:///${opens.replaceAll('\\', '/')}`);
  const content = `<toast duration="long" activationType="protocol" launch="${address}"><visual><binding template="ToastGeneric">${texts}</binding></visual>`
    + `<actions><action content="대시보드 열기" activationType="protocol" arguments="${address}"/></actions></toast>`;
  await powershell(`$name = 'HKCU:\\Software\\Classes\\AppUserModelId\\${APP}'
if (-not (Test-Path $name)) { New-Item -Path $name -Force | Out-Null }
Set-ItemProperty -Path $name -Name DisplayName -Value 'write machine'
[Windows.UI.Notifications.ToastNotificationManager, Windows.UI.Notifications, ContentType = WindowsRuntime] | Out-Null
[Windows.Data.Xml.Dom.XmlDocument, Windows.Data.Xml.Dom, ContentType = WindowsRuntime] | Out-Null
$content = New-Object Windows.Data.Xml.Dom.XmlDocument
$content.LoadXml(${quote(content)})
$toast = New-Object Windows.UI.Notifications.ToastNotification $content
$toast.Tag = 'problem'
[Windows.UI.Notifications.ToastNotificationManager]::CreateToastNotifier(${quote(APP)}).Show($toast)`);
}
