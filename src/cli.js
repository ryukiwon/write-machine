// 작업 스케줄러가 시각마다 부른다: node src/cli.js run
import { appendFileSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { DATA_DIR, openDb } from './db.js';
import { toast, troubleNews } from './notify.js';
import { runRound } from './round.js';
import { loadSecrets } from './secrets.js';
import { stamp } from './time.js';

function log(line) {
  console.log(line);
  mkdirSync(DATA_DIR, { recursive: true });
  appendFileSync(join(DATA_DIR, 'run.log'), `${stamp()} ${line}\n`);
}

if (process.argv[2] === 'run') {
  let news;
  try {
    const db = openDb();
    const failures = await runRound({ db, secrets: loadSecrets, log });
    if (failures.length) process.exitCode = 1;
    news = troubleNews(db, failures);
  } catch (error) {
    log(`오류: ${error.stack}`);
    process.exitCode = 1;
    news = { title: '자동 실행이 멈췄어요', body: `예상하지 못한 오류예요. ${error.message}` };
  }
  if (news) await toast(news).catch((error) => log(`알림을 띄우지 못했어요. ${error.message}`));
} else {
  console.log('사용법: node src/cli.js run');
}
