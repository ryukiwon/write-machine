/** 화면에 그대로 보여 줄 수 있는 안내 */
export class UserError extends Error {}

export function need(ok, message) {
  if (!ok) throw new UserError(message);
}
