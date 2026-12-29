// 작업 스케줄러와 알림처럼 Windows에 맡기는 일은 PowerShell로 한다.
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

const run = promisify(execFile);

/** PowerShell은 ‘ ’도 작은따옴표로 읽어서, 겹쳐 적지 않으면 글이 거기서 끊긴다. */
export const quote = (text) => `'${text.replace(/['‘’‚‛]/g, '$&$&')}'`;

export async function powershell(script) {
  const full = `$ErrorActionPreference = 'Stop'\n$ProgressPreference = 'SilentlyContinue'\n[Console]::OutputEncoding = [Text.Encoding]::UTF8\n${script}`;
  const encoded = Buffer.from(full, 'utf16le').toString('base64');
  const { stdout } = await run('powershell.exe', ['-NoProfile', '-NonInteractive', '-EncodedCommand', encoded], { windowsHide: true, timeout: 60000 })
    .catch((cause) => { throw new Error('PowerShell 명령이 실패했어요.', { cause }); });
  return stdout.trim();
}
