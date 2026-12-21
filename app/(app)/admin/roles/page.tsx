import { Fragment } from "react";
import { Check } from "lucide-react";
import { ALL_ROLES, MODULES, PERMS, ZONE_LABEL, modPerm, type PermDef } from "@/lib/modules";
import { ZONE_ORDER } from "@/lib/module-cards";
import { loadAdminPeople } from "@/lib/admin/people-query";
import { adjustablePerms, permEnabled } from "@/lib/admin/perm-view";
import { ROLE_LABEL } from "@/lib/monitor/labels";
import { AdminHeader, requireAdminConsole } from "../admin-ui";

export const dynamic = "force-dynamic";

/**
 * /admin/roles — 功能 × 角色:每個角色預設能用什麼。唯讀 —
 * 角色預設寫在 lib/modules.ts,多數頁面仍直接看角色,在畫面上改了不會生效,所以不給改。
 */
export default async function AdminRolesPage() {
  const { systemAdmin } = await requireAdminConsole();
  const people = (await loadAdminPeople()).filter((p) => p.isActive);
  const roles = [...ALL_ROLES].reverse();
  const adjustable = new Set(adjustablePerms().map((p) => p.key));

  const row = (p: PermDef) => (
    <tr key={p.key}>
      <th
        scope="row"
        className={`sticky left-0 z-[1] border-b border-divider bg-card py-2.5 pr-3 text-left font-normal ${
          p.kind === "action" ? "pl-8 text-muted-foreground" : "pl-4 text-foreground"
        }`}
      >
        {p.label}
        {adjustable.has(p.key) && (
          <span className="ml-2 rounded-full bg-copper-soft px-2 py-0.5 text-xs whitespace-nowrap text-accent">
            可單獨調整
          </span>
        )}
      </th>
      {roles.map((role) => (
        <td key={role} className="border-b border-divider px-2 py-2.5 text-center">
          {(p.roles as readonly string[]).includes(role) ? (
            <Check className="mx-auto size-4 text-success" aria-label="可以用" />
          ) : (
            <span className="text-faint">
              <span aria-hidden>—</span>
              <span className="sr-only">不能用</span>
            </span>
          )}
        </td>
      ))}
    </tr>
  );

  return (
    <div className="mx-auto max-w-6xl">
      <AdminHeader active="roles" systemAdmin={systemAdmin} />
      <div className="relative overflow-x-auto rounded-md border border-border bg-card">
        <table className="w-full min-w-[600px] table-fixed border-separate border-spacing-0 text-sm">
          <thead>
            <tr className="text-muted-foreground">
              <th className="sticky left-0 z-[2] w-[32%] border-b border-border bg-surface px-4 py-2.5 text-left font-medium">
                功能
              </th>
              {roles.map((role) => (
                <th key={role} className="border-b border-border bg-surface px-2 py-2.5 text-center font-medium">
                  <span className="block text-foreground">{ROLE_LABEL[role]}</span>
                  <span className="text-xs font-normal">{people.filter((p) => p.role === role).length} 人</span>
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {ZONE_ORDER.map((zone) => {
              const modules = MODULES.filter(
                (m) => m.zone === zone && m.systemAdmin !== "only" && m.nav !== false && permEnabled(modPerm(m.key)),
              );
              if (modules.length === 0) return null;
              return (
                <Fragment key={zone}>
                  <tr>
                    <th
                      colSpan={roles.length + 1}
                      className="border-b border-divider bg-background px-4 py-1.5 text-left text-xs font-medium text-accent"
                    >
                      <span className="sticky left-4">{ZONE_LABEL[zone]}</span>
                    </th>
                  </tr>
                  {modules.flatMap((m) => PERMS.filter((p) => p.module === m.key).map(row))}
                </Fragment>
              );
            })}
          </tbody>
        </table>
      </div>
      <p className="mt-2 text-sm text-muted-foreground">
        這一頁只能看。角色的預設要改請告訴系統管理者；單一個人的調整在「人員權限」。
      </p>
    </div>
  );
}
