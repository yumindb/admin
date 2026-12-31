import { childPerms, modPerm, permDef, type PermDef } from "@/lib/modules";
import { effectivePerms, type PermOverride } from "./effective";
import { checkOverrideChange, type RuleResult } from "./rules";

/**
 * 對某個人「打開 / 關掉」一個功能,實際要改哪幾列個人設定(純函式,畫面與寫入共用)。
 *
 *   - 跟角色預設一樣就不留個人設定(角色本來就有的,打開 = 拿掉先前的關閉)。
 *   - 關掉一個功能 → 底下跟著它的細項一起關(關掉「案件」,開案與修改也關)。
 *   - 重新打開一個功能 → 底下當初一起關掉的細項回到角色預設。
 *   - 打開一個細項 → 上一層功能沒開的話一起開(不然有權限也進不去)。
 */
export type AccessWrite = { permKey: string; effect: "grant" | "deny" | null };

export type AccessInput = {
  actor: { id: string; role: string };
  target: { id: string; role: string };
  overrides: readonly PermOverride[];
  permKey: string;
  open: boolean;
};

const byRole = (def: PermDef, role: string) => (def.roles as readonly string[]).includes(role);

export function planAccessChange(
  input: AccessInput,
): { ok: true; writes: AccessWrite[] } | { ok: false; error: string } {
  const { target, overrides, permKey, open } = input;
  const def = permDef(permKey);
  if (!def) return { ok: false, error: "沒有這個權限" };
  const perms = effectivePerms({ role: target.role, overrides });
  const current = (key: string) => overrides.find((o) => o.perm_key === key)?.effect ?? null;

  const writes: AccessWrite[] = [];
  const set = (d: PermDef, on: boolean) => {
    const effect = on === byRole(d, target.role) ? null : on ? ("grant" as const) : ("deny" as const);
    if (effect !== current(d.key)) writes.push({ permKey: d.key, effect });
  };

  set(def, open);
  if (def.kind === "module") {
    for (const child of childPerms(permKey)) {
      if (!open) {
        if (perms.has(child.key)) set(child, false);
      } else if (current(child.key) === "deny") {
        set(child, true);
      }
    }
  } else if (open && def.withModule) {
    const parent = permDef(modPerm(def.module))!;
    if (!perms.has(parent.key)) set(parent, true);
  }

  // 至少驗一次本身:沒有東西要寫(本來就是這樣)也要是「可以動」的權限
  const checks: AccessWrite[] = writes.length > 0 ? writes : [{ permKey, effect: null }];
  for (const w of checks) {
    const rule: RuleResult = checkOverrideChange({ actor: input.actor, target, permKey: w.permKey, effect: w.effect });
    if (!rule.ok) return rule;
  }
  return { ok: true, writes };
}
