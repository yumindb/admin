import { bidEnabled } from "@/lib/bid/enabled";
import { BID_PERM } from "@/lib/bid/config";
import { financeEnabled } from "@/lib/finance/enabled";
import { FINANCE_PERM } from "@/lib/finance/config";
import { MODULES, PERMS, ZONE_LABEL, modPerm, pageOpens, pageByPath, type ModuleZone, type PermDef } from "@/lib/modules";
import { ZONE_ORDER } from "@/lib/module-cards";
import { effectivePerms, type PermOverride } from "@/lib/perms/effective";
import { planAccessChange } from "@/lib/perms/plan";

/**
 * 「某個人的權限」頁要顯示的東西(純計算):一個功能一列,一列一個開關。
 * 能不能按一律問 planAccessChange() — 跟真正寫入時是同一條規則。
 */
export type AccessRow = {
  key: string;
  label: string;
  desc: string;
  /** 現在能不能用 */
  open: boolean;
  /** 跟角色預設不一樣的地方:單獨打開 / 單獨關掉;null = 照角色 */
  custom: "grant" | "deny" | null;
  /** 正在看的人可不可以按 */
  canToggle: boolean;
  /** 上一列功能底下的細項(縮排) */
  child: boolean;
};

export type AccessZone = { zone: ModuleZone; label: string; rows: AccessRow[] };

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
}): { zones: AccessZone[]; always: string[] } {
  const { actor, target, overrides, systemAdmin } = input;
  const perms = effectivePerms({ role: target.role, overrides, systemAdmin });

  const row = (p: PermDef): AccessRow | null => {
    const byRole = (p.roles as readonly string[]).includes(target.role);
    const open = perms.has(p.key);
    const givable = (p.grant?.to as readonly string[] | undefined)?.includes(target.role) ?? false;
    // 跟著角色走、這個角色沒有的(寫日誌、簽核):列出來也不能按,不列
    if (!byRole && !givable && !open) return null;
    const plan = planAccessChange({ actor, target, overrides, permKey: p.key, open: !open });
    return {
      key: p.key,
      label: p.label,
      desc: p.desc,
      open,
      custom: open === byRole ? null : open ? "grant" : "deny",
      canToggle: plan.ok,
      child: p.withModule,
    };
  };

  const rowsOf = new Map(adjustablePerms().map((p) => [p, row(p)] as const));
  const zones: AccessZone[] = [];
  for (const zone of ZONE_ORDER) {
    const inZone = new Set(MODULES.filter((m) => m.zone === zone).map((m) => m.key));
    const rows = [...rowsOf].filter(([p, r]) => r !== null && inZone.has(p.module)).map(([, r]) => r!);
    if (rows.length > 0) zones.push({ zone, label: ZONE_LABEL[zone], rows });
  }

  // 不能單獨開關、但這個人用得到的(請假、消息、我的帳號…)
  const always = MODULES.filter((m) => {
    const p = PERMS.find((x) => x.key === modPerm(m.key))!;
    if (isAdjustable(p) || m.key === "payslip") return false;
    return pageOpens(pageByPath(m.path)!, { role: target.role, perms, systemAdmin });
  }).map((m) => m.title);

  return { zones, always };
}

/** 「單獨打開 1 項、關掉 1 項」;沒有個人調整回 null */
export function overrideSummary(overrides: readonly PermOverride[]): string | null {
  const keys = new Set(adjustablePerms().map((p) => p.key));
  const known = overrides.filter((o) => keys.has(o.perm_key));
  const grant = known.filter((o) => o.effect === "grant").length;
  const deny = known.filter((o) => o.effect === "deny").length;
  const parts = [grant && `打開 ${grant} 項`, deny && `關掉 ${deny} 項`].filter(Boolean);
  return parts.length > 0 ? `單獨${parts.join("、")}` : null;
}
