// 앞으로 올릴 글을 미리 보여 준다. 실제로 올릴 때와 같은 규칙(schedule.js, topics.js)을 앞으로의 시각에 차례로 맞춰 본다.
import { hasRoom } from './schedule.js';
import { addDays, fromKst, stamp } from './time.js';
import { chooseTopic } from './topics.js';

/**
 * lines는 계정마다 { data: readTopicData가 읽은 것, missed: 못 올린 시각들 }, checks는 정해진 시각 말고 프로그램이 깨어나는 시각들.
 * 시각 순서로, 같은 시각이면 계정 순서로 [{ account, at: 올릴 때, slot: 채우는 자리, why: 'time' | 'missed' | 'extra', topic, text, by, note }]를 돌려준다.
 * 정해진 시각인데 올릴 것이 없으면 topic이 null이다.
 */
export function planAhead(lines, { days = 14, now = new Date(), checks = [] } = {}) {
  const from = stamp(now);
  const tips = new Map(); // 관람 준비 글은 여러 계정이 함께 세므로, 미리 볼 때도 하나를 같이 쓴다.
  const copyOf = (shared) => tips.get(shared) ?? tips.set(shared, new Map(shared)).get(shared);
  const accounts = lines.map(({ data, missed = [] }) => ({
    data: { ...data, tips: copyOf(data.tips) }, missed: [...missed], sent: data.history.map((h) => h.at), none: false,
  }));
  const clock = [...new Set([...lines.flatMap(({ data }) => data.rules.times), ...checks])].sort();
  const plan = [];

  const put = (account, { at, slot, why }) => {
    const { data } = account;
    const choice = chooseTopic(data, slot, fromKst(at), { extra: why === 'extra' });
    if (!choice.topic && why !== 'time') return false;
    plan.push({ account: data.rules.id, at, slot, why, ...choice });
    if (!choice.topic) return true;
    const { topic: key, kind, artist, category, items } = choice.topic;
    const date = at.slice(0, 10);
    data.history = [...data.history, { topic: key, kind, artist, category, items, at, date }];
    data.pins = data.pins.filter((pin) => pin.slot !== slot);
    if (kind === 'tip') data.tips.set(items[0], date);
    account.sent.push(at);
    return true;
  };

  for (let day = 0; day < days; day += 1) {
    const date = addDays(from.slice(0, 10), day);
    for (const account of accounts) account.none = false; // 더 올릴 것이 없으면 그날은 다시 보지 않는다. 하루 안에는 새 소식이 더 생기지 않는다.
    for (const time of clock) {
      const at = `${date} ${time}`;
      if (at <= from) continue;
      for (const account of accounts) {
        const { data: { rules }, missed, sent } = account;
        if (rules.times.includes(time)) { put(account, { at, slot: at, why: 'time' }); continue; }
        if (missed.length && hasRoom(rules, sent, fromKst(at))) {
          while (missed.length && !put(account, { at, slot: missed.shift(), why: 'missed' }));
        } else if (rules.extra && !account.none && hasRoom(rules, sent, fromKst(at), { spread: true })) {
          account.none = !put(account, { at, slot: at, why: 'extra' });
        }
      }
    }
  }
  return plan;
}
