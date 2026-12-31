import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { ChevronRight } from "lucide-react";
import { tryGetActor, type Actor } from "@/lib/auth/require-role";
import { isSystemAdmin } from "@/lib/monitor/access";
import { modPerm, pageByPath, pageOpens } from "@/lib/modules";
import type { PermSet } from "@/lib/perms/effective";
import { getPerms } from "@/lib/perms/server";

/**
 * 後台各頁共用:進門檢查、標題、連結清單。
 * 分頁在導覽列的「系統」底下(lib/nav.ts);手機沒有那一排,所以頁面裡再放一列,只有手機看得到。
 */

export const ADMIN_PERM = modPerm("admin");

export async function requireAdminConsole(): Promise<{ actor: Actor; perms: PermSet; systemAdmin: boolean }> {
  const actor = await tryGetActor();
  if (!actor) redirect("/login");
  const perms = await getPerms(actor);
  if (!perms.has(ADMIN_PERM)) notFound();
  return { actor, perms, systemAdmin: isSystemAdmin(actor) };
}

export type AdminTab = "accounts" | "roles" | "activity" | "settings" | "records";

const TABS: { key: AdminTab; href: string; label: string }[] = [
  { key: "accounts", href: "/accounts", label: "帳號管理" },
  { key: "roles", href: "/admin/roles", label: "角色權限" },
  { key: "activity", href: "/admin/activity", label: "網站動態" },
  { key: "settings", href: "/admin/settings", label: "設定" },
  { key: "records", href: "/admin/records", label: "紀錄" },
];

export function AdminHeader({ active }: { active: AdminTab }) {
  return (
    <div className="mb-5">
      <AdminTabsMobile active={active} />
      <h1 className="text-2xl font-semibold text-primary md:text-3xl">
        {TABS.find((t) => t.key === active)?.label}
      </h1>
    </div>
  );
}

/** 手機用的分頁列(電腦在導覽列第二排) */
export function AdminTabsMobile({ active }: { active: AdminTab }) {
  return (
    <nav
      className="-mx-1 mb-4 flex gap-x-4 overflow-x-auto border-b border-border px-1 [scrollbar-width:none] md:hidden"
      aria-label="系統的頁面"
    >
      {TABS.map((t) => (
        <Link
          key={t.key}
          href={t.href}
          aria-current={t.key === active ? "page" : undefined}
          className={`inline-flex min-h-11 shrink-0 items-center border-b-2 px-0.5 text-base ${
            t.key === active
              ? "border-primary font-semibold text-primary"
              : "border-transparent text-muted-foreground hover:text-primary"
          }`}
        >
          {t.label}
        </Link>
      ))}
    </nav>
  );
}

export type LinkItem = { path: string; title: string; desc: string };

/** 只留這個人打得開的頁(照 lib/modules.ts;還沒登記的頁也不會出現) */
export function openLinks(
  items: readonly LinkItem[],
  who: { actor: Actor; perms: PermSet; systemAdmin: boolean },
): LinkItem[] {
  return items.filter((i) => {
    const page = pageByPath(i.path);
    return page !== undefined && pageOpens(page, { role: who.actor.role, perms: who.perms, systemAdmin: who.systemAdmin });
  });
}

/** 整列可以點的清單(設定、紀錄) */
export function LinkList({ items }: { items: readonly LinkItem[] }) {
  return (
    <ul className="divide-y divide-divider overflow-hidden rounded-md border border-border bg-card">
      {items.map((i) => (
        <li key={i.path}>
          <Link href={i.path} className="flex min-h-14 items-center gap-4 px-4 py-3 hover:bg-surface-hover">
            <span className="min-w-0 flex-1">
              <span className="block font-medium text-primary">{i.title}</span>
              <span className="block text-sm text-muted-foreground">{i.desc}</span>
            </span>
            <ChevronRight className="size-4 shrink-0 text-copper" aria-hidden />
          </Link>
        </li>
      ))}
    </ul>
  );
}
