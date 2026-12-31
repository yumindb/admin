import { redirect } from "next/navigation";
import { tryGetActor, type Actor } from "@/lib/auth/require-role";
import { ALL_MODULES_PATH, pageByPath, pageOpens } from "@/lib/modules";
import { isSystemAdmin } from "@/lib/monitor/access";
import type { PermSet } from "./effective";
import { getPerms } from "./server";

/**
 * 頁面開頭的檢查 — 每一頁都用它,規則跟功能清單(lib/modules.ts 的 pageOpens)是同一條。
 *
 *   const { actor, perms } = await requirePage("/cases/new");
 *
 * 沒登入 → /login;沒有權限 → 「全部功能」頁,上面寫哪個功能沒有開給他。
 * 有權限、只是角色不對(核定人不能送假單)→ 回到那個功能的入口。
 */
export async function requirePage(
  path: string,
): Promise<{ actor: Actor; perms: PermSet; systemAdmin: boolean; opens: (path: string) => boolean }> {
  const page = pageByPath(path);
  if (!page) throw new Error(`功能清單沒有這一頁：${path}`);
  const actor = await tryGetActor();
  if (!actor) redirect("/login");
  const perms = await getPerms(actor);
  const systemAdmin = isSystemAdmin(actor);
  if (!pageOpens(page, { role: actor.role, perms, systemAdmin })) {
    const roleOnly = page.onlyRoles && !page.onlyRoles.includes(actor.role) && perms.has(page.perm);
    redirect(roleOnly && page.module.path !== path ? page.module.path : noAccessPath(page.perm));
  }
  const who = { role: actor.role, perms, systemAdmin };
  return {
    actor,
    perms,
    systemAdmin,
    /** 這個人打不打得開另一頁(連結要不要出現) */
    opens: (other) => {
      const p = pageByPath(other);
      return p !== undefined && pageOpens(p, who);
    },
  };
}

/** 被擋下來時去的地方;那一頁照 key 寫出功能名稱 */
export function noAccessPath(permKey: string): string {
  return `${ALL_MODULES_PATH}?no=${encodeURIComponent(permKey)}`;
}
