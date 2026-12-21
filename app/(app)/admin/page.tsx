import Link from "next/link";
import { ALL_ROLES } from "@/lib/modules";
import { loadAdminPeople } from "@/lib/admin/people-query";
import { overrideSummary } from "@/lib/admin/perm-view";
import { ROLE_LABEL } from "@/lib/monitor/labels";
import { formatDateTW } from "@/lib/datetime";
import { Button } from "@/components/ui/button";
import { AdminHeader, requireAdminConsole } from "./admin-ui";
import { PeopleList, type PersonRow } from "./people-list";

export const dynamic = "force-dynamic";

/**
 * /admin — 管理員後台的第一頁:人員權限。一人一列,點進去看他能用什麼、單獨開通或關閉。
 * 帳號本身(新增、改角色、重設密碼、停用)還是在人員管理(/staff),這裡放一顆按鈕過去。
 * 核定人與系統管理者看得到;能不能改由 lib/perms/rules.ts 決定。
 */
export default async function AdminPeoplePage() {
  const { systemAdmin } = await requireAdminConsole();
  const people = await loadAdminPeople();
  const rolesTopDown = [...ALL_ROLES].reverse();
  const order = (role: string) => {
    const i = (rolesTopDown as readonly string[]).indexOf(role);
    return i < 0 ? 99 : i;
  };
  const rows: PersonRow[] = people
    .sort((a, b) => order(a.role) - order(b.role) || a.name.localeCompare(b.name, "zh-TW"))
    .map((p) => ({
      id: p.id,
      name: p.name,
      username: p.username,
      role: p.role,
      roleLabel: ROLE_LABEL[p.role] ?? p.role,
      isActive: p.isActive,
      adjusted: overrideSummary(p.overrides),
      lastSignIn: p.lastSignIn ? formatDateTW(p.lastSignIn) : null,
    }));

  return (
    <div className="mx-auto max-w-6xl">
      <AdminHeader active="people" systemAdmin={systemAdmin} />
      <PeopleList
        rows={rows}
        roles={rolesTopDown.map((role) => ({ role, label: ROLE_LABEL[role] }))}
        tools={
          <Button asChild variant="outline" size="lg">
            <Link href="/staff">人員管理</Link>
          </Button>
        }
      />
    </div>
  );
}
