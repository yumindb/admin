import { bidEnabled } from "@/lib/bid/enabled";
import { BID_PERM } from "@/lib/bid/config";
import { financeEnabled } from "@/lib/finance/enabled";
import { FINANCE_PERM } from "@/lib/finance/config";
import { MODULES, PERMS, ZONE_LABEL, modPerm, type ModuleZone, type PermDef } from "@/lib/modules";
import { ZONE_ORDER } from "@/lib/module-cards";
import { effectivePerms, type PermOverride } from "@/lib/perms/effective";
import { checkOverrideChange } from "@/lib/perms/rules";

/**
 * 管理員後台「某個人的權限」要顯示的東西(純計算)。
 * 能不能改、能改成什麼,一律問 checkOverrideChange() — 跟真正寫入時是同一條規則。
 */
export type PermChoice = "grant" | "deny" | null;

export type AdjustableRow = {
  key: string;
  label: string;
  desc: string;
  /** 角色預設有沒有 */
  byRole: boolean;
  /** 現在的個人設定 */
  current: PermChoice;
  /** 現在實際能不能用 */
  effective: boolean;
  /** 可以選的(含「照角色」);空的 = 不能改 */
  choices: PermChoice[];
  /** 不能改的原因 */
  locked: string | null;
};

export type ZoneAccess = {
  zone: ModuleZone;
  label: string;
  modules: { key: string; title: string; open: boolean; actions: { key: string; label: string; open: boolean }[] }[];
};

/** 這個環境有沒有開這個功能(財務系統、投標估價目前只在測試站) */
export function permEnabled(key: string): boolean {
  if (key === FINANCE_PERM) return financeEnabled();
  if (key === BID_PERM) return bidEnabled();
  return true;
}

const isAdjustable = (p: PermDef) => p.wired && p.grant !== undefined;

export function adjustablePerms(): PermDef[] {
  return PERMS.filter((p) => isAdjustable(p) && permEnabled(p.key));
}

export function personAccess(input: {
  actor: { id: string; role: string };
  target: { id: string; role: string };
  overrides: readonly PermOverride[];
  /** 對象在系統管理者名單上 */
  systemAdmin: boolean;
}): { adjustable: AdjustableRow[]; zones: ZoneAccess[] } {
  const { actor, target, overrides } = input;
  const perms = effectivePerms({ role: target.role, overrides, systemAdmin: input.systemAdmin });

  const adjustable = adjustablePerms().map((p): AdjustableRow => {
    const byRole = (p.roles as readonly string[]).includes(target.role);
    const current = overrides.find((o) => o.perm_key === p.key)?.effect ?? null;
    const check = (effect: PermChoice) => checkOverrideChange({ actor, target, permKey: p.key, effect });
    const change: PermChoice = byRole ? "deny" : "grant";
    const reset = check(null);
    const choices: PermChoice[] = [];
    // 沒有可以改的方向、也沒有個人設定要取消 → 這一列只顯示現況
    if (reset.ok && (check(change).ok || current !== null)) {
      choices.push(null);
      if (check(change).ok) choices.push(change);
      if (current !== null && !choices.includes(current)) choices.push(current);
    }
    const why = reset.ok ? check(change) : reset;
    return {
      key: p.key,
      label: p.label,
      desc: p.desc,
      byRole,
      current,
      effective: perms.has(p.key),
      choices,
      locked: choices.length > 0 || why.ok ? null : why.error,
    };
  });

  const zones: ZoneAccess[] = [];
  for (const zone of ZONE_ORDER) {
    const modules = MODULES.filter((m) => m.zone === zone)
      // 系統監控這類只看名單的、選單上不公開的:沒有就不列
      .filter((m) => perms.has(modPerm(m.key)) || (!m.systemAdmin && m.nav !== false))
      // 上面「可以單獨調整」已經列過整個功能的,這裡不重複
      .filter((m) => !PERMS.some((p) => p.key === modPerm(m.key) && isAdjustable(p)))
      .map((m) => ({
        key: m.key,
        title: m.title,
        open: perms.has(modPerm(m.key)),
        actions: PERMS.filter((p) => p.kind === "action" && p.module === m.key && !isAdjustable(p)).map((p) => ({
          key: p.key,
          label: p.label,
          open: perms.has(p.key),
        })),
      }));
    if (modules.length > 0) zones.push({ zone, label: ZONE_LABEL[zone], modules });
  }
  return { adjustable, zones };
}

/** 「開通 1 項、關閉 1 項」;沒有個人調整回 null */
export function overrideSummary(overrides: readonly PermOverride[]): string | null {
  const keys = new Set(adjustablePerms().map((p) => p.key));
  const known = overrides.filter((o) => keys.has(o.perm_key));
  const grant = known.filter((o) => o.effect === "grant").length;
  const deny = known.filter((o) => o.effect === "deny").length;
  const parts = [grant && `開通 ${grant} 項`, deny && `關閉 ${deny} 項`].filter(Boolean);
  return parts.length > 0 ? parts.join("、") : null;
}
