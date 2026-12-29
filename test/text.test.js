import assert from 'node:assert/strict';
import test from 'node:test';
import { defuse, looksLikeUrl, weight } from '../src/text.js';
import { dayRange, daysBetween, kst } from '../src/time.js';

test('글자 수는 X 규칙대로 센다', () => {
  assert.equal(weight('abc 123'), 7);
  assert.equal(weight('콘서트'), 6);
  assert.equal(weight('🎤'), 2);
  assert.equal(weight('👨‍👩‍👧'), 2);
  assert.equal(weight('보기 https://link.coupang.com/a/abcdefghijklmnopqrstuvwxyz'), 5 + 23);
});

test('제목 속 점이 링크로 바뀌지 않게 한다', () => {
  assert.equal(looksLikeUrl('SOMETHING.LIVE'), true);
  assert.equal(looksLikeUrl('kopis.or.kr'), true);
  assert.equal(looksLikeUrl('1.22(금) F.L.Y. No.1'), false);
  assert.equal(looksLikeUrl(defuse('SOMETHING.LIVE @KSPO')), false);
  assert.equal(defuse('@KSPO'), '@ KSPO');
});

test('날짜는 한국 시간으로 다룬다', () => {
  assert.deepEqual(kst(new Date('2026-12-31T15:30:00Z')), { date: '2027-01-01', time: '00:30' });
  assert.equal(daysBetween('2026-12-28', '2027-01-01'), 4);
  assert.equal(dayRange('2027-01-22', '2027-01-24'), '1.22(금)–24(일)');
  assert.equal(dayRange('2027-01-30', '2027-02-01'), '1.30(토)–2.1(월)');
});
