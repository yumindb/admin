import { permDef } from "@/lib/modules";

/**
 * 誰可以改誰的個人權限(純函式,給 lib/perms/plan.ts、admin.ts 與測試用)。
 *
 * 規則:
 *   1. 不能改自己的(打開、關掉都不行)— 不管是誰。
 *   2. 只有清單上 wired 而且寫了 grant 規則的權限才能改;沒寫的是每個人都有的
 *      (請假、消息、我的帳號)或跟著角色 / 名單走的(管理員後台、系統監控)。
 *   3. 只有清單上 grant.by 的角色可以動(目前都是核定人)。辦公室助理不能開任何權限給任何人。
 *   4. 開通:對象的角色要在 grant.to 裡(寫日誌、簽核跟著角色走,不能另外開給別的角色)。
 *   5. 關閉:只能關「對象的角色預設就有」的;要拿掉先前的開通是「取消」(effect = null)。
 *   6. 系統監控這類只看環境變數名單的權限,這裡一律不能改。
 */
export type OverrideChange = {
  actor: { id: string; role: string };
  target: { id: string; role: string };
  permKey: string;
  /** grant = 開通;deny = 關閉;null = 取消個人設定(回到角色預設) */
  effect: "grant" | "deny" | null;
};

export type RuleResult = { ok: true } | { ok: false; error: string };

const no = (error: string): RuleResult => ({ ok: false, error });

export function checkOverrideChange(change: OverrideChange): RuleResult {
  const def = permDef(change.permKey);
  if (!def) return no("沒有這個權限");
  if (def.envOnly) return no("這個權限由系統管理者名單決定，不能在這裡調整");
  if (change.actor.id === change.target.id) return no("不能調整自己的權限");
  if (!def.wired || !def.grant) return no(`「${def.label}」不能對個人調整`);
  if (!(def.grant.by as readonly string[]).includes(change.actor.role)) {
    return no("只有核定人可以調整別人的權限");
  }

  const targetHasByRole = (def.roles as readonly string[]).includes(change.target.role);
  if (change.effect === "grant") {
    if (targetHasByRole) return no(`這個角色本來就有「${def.label}」，不用另外開通`);
    if (!(def.grant.to as readonly string[]).includes(change.target.role)) {
      return no(`「${def.label}」跟著角色走，要給他請改他的角色`);
    }
  }
  if (change.effect === "deny" && !targetHasByRole) {
    return no(`這個角色本來就沒有「${def.label}」`);
  }
  return { ok: true };
}
