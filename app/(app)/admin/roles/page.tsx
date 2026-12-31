import { Fragment } from "react";
import { Check } from "lucide-react";
import { ALL_ROLES, MODULES, PERMS, ZONE_LABEL, modPerm, type PermDef } from "@/lib/modules";
import { ZONE_ORDER } from "@/lib/module-cards";
import { loadAdminPeople } from "@/lib/admin/people-query";
import { permEnabled } from "@/lib/admin/perm-view";
import { ROLE_LABEL } from "@/lib/monitor/labels";
import { AdminHeader, requireAdminConsole } from "../admin-ui";

export const dynamic = "force-dynamic";

/**
 * /admin/roles — 功能 × 角色:選了這個角色,預設能用什麼。唯讀(預設寫在 lib/modules.ts);
 * 對某一個人打開或關掉在 /accounts/[id]。
 */
export default async function AdminRolesPage() {
  await requireAdminConsole();
  const people = (await loadAdminPeople()).filter((p) => p.isActive);
  const roles = [...ALL_ROLES].reverse();

  const row = (p: PermDef) => (
    <tr key={p.key}>
      <th
        scope="row"
        className={`sticky left-0 z-[1] border-b border-divider bg-card py-2.5 pr-3 text-left font-normal ${
          p.kind === "action" ? "pl-8 text-muted-foreground" : "pl-4 text-foreground"
        }`}
      >
        {p.label}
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
    <div className="mx-auto max-w-7xl">
      <AdminHeader active="roles" />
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
        這是選了角色之後的預設。要對某個人單獨打開或關掉，到「帳號管理」點那個人的「權限」。
      </p>
    </div>
  );
}
