// 작업 스케줄러가 시각마다 부른다: node src/cli.js run
import { appendFileSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { DATA_DIR, openDb } from './db.js';
import { runRound } from './round.js';
import { loadSecrets } from './secrets.js';
import { stamp } from './time.js';

function log(line) {
  console.log(line);
  mkdirSync(DATA_DIR, { recursive: true });
  appendFileSync(join(DATA_DIR, 'run.log'), `${stamp()} ${line}\n`);
}

if (process.argv[2] === 'run') {
  try {
    if (!await runRound({ db: openDb(), secrets: loadSecrets, log })) process.exitCode = 1;
  } catch (error) {
    log(`오류: ${error.stack}`);
    process.exitCode = 1;
  }
} else {
  console.log('사용법: node src/cli.js run');
}
