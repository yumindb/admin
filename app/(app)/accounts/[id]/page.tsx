import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { loadAdminPeople } from "@/lib/admin/people-query";
import { overrideSummary, personAccess } from "@/lib/admin/perm-view";
import { loadEmployeeNames } from "@/lib/employees";
import { links } from "@/lib/links";
import { ROLE_LABEL } from "@/lib/monitor/labels";
import { Button } from "@/components/ui/button";
import { requireAdminConsole } from "@/app/(app)/admin/admin-ui";
import { PermSwitch } from "./perm-switch";

export const dynamic = "force-dynamic";

/** /accounts/[id] — 某個人能用哪些功能:角色帶出預設,每一項可以單獨打開或關掉 */
export default async function AdminPersonPage({ params }: { params: Promise<{ id: string }> }) {
  const { actor, systemAdmin } = await requireAdminConsole();
  const { id } = await params;
  const person = (await loadAdminPeople()).find((p) => p.id === id);
  if (!person) {
    // 網站動態會連到這裡;那個人可能是沒有帳號的員工(排班、點名的對象)
    if ((await loadEmployeeNames([id])).has(id)) redirect("/staff");
    notFound();
  }

  const { zones, always } = personAccess({
    actor: { id: actor.id, role: actor.role },
    target: { id: person.id, role: person.role },
    overrides: person.overrides,
    systemAdmin: person.systemAdmin,
  });
  const roleLabel = ROLE_LABEL[person.role] ?? person.role;
  const lock =
    actor.id === person.id ? "不能調整自己的權限。" : actor.role !== "owner" ? "只有核定人可以調整，這裡只能看。" : null;

  return (
    <div className="mx-auto max-w-7xl">
      <nav className="mb-3 text-sm text-muted-foreground" aria-label="目前位置">
        <Link href="/accounts" className="hover:text-accent">
          帳號管理
        </Link>
        <span className="mx-1.5">／</span>
        <span>{person.name}</span>
      </nav>
      <div className="mb-6 flex flex-wrap items-center gap-x-4 gap-y-2">
        <h1 className="text-2xl font-semibold text-primary md:text-3xl">{person.name}的權限</h1>
        <span className="text-sm text-muted-foreground">
          {roleLabel}
          {person.username && `・${person.username}`}
          {!person.isActive && "・已停用"}
        </span>
        <span className="rounded-full bg-copper-soft px-2.5 py-1 text-sm text-accent">
          {overrideSummary(person.overrides) ?? `照「${roleLabel}」的預設`}
        </span>
        {systemAdmin && (
          <Button asChild variant="outline" className="ml-auto">
            <Link href={links.timeline(person.id)}>使用足跡</Link>
          </Button>
        )}
      </div>
      {lock && <p className="mb-4 text-sm text-muted-foreground">{lock}</p>}

      <div className="gap-5 lg:columns-2">
        {zones.map((z) => (
          <section key={z.zone} className="mb-5 break-inside-avoid" aria-labelledby={`access-${z.zone}`}>
            <h2 id={`access-${z.zone}`} className="mb-2 font-semibold text-primary">
              {z.label}
            </h2>
            <ul className="divide-y divide-divider rounded-md border border-border bg-card">
              {z.rows.map((r) => (
                <li key={r.key} className={`flex items-center gap-4 py-3 pr-4 ${r.child ? "pl-9" : "pl-4"}`}>
                  <div className="min-w-0 flex-1">
                    <p className="flex flex-wrap items-center gap-x-2 gap-y-1 font-medium text-foreground">
                      {r.label}
                      {r.custom && (
                        <span className="rounded-full bg-copper-soft px-2 py-0.5 text-xs font-normal whitespace-nowrap text-accent">
                          {r.custom === "grant" ? "單獨打開" : "單獨關掉"}
                        </span>
                      )}
                    </p>
                    <p className="text-sm text-muted-foreground">{r.desc}</p>
                  </div>
                  <PermSwitch
                    userId={person.id}
                    userName={person.name}
                    permKey={r.key}
                    label={r.label}
                    open={r.open}
                    disabled={!r.canToggle}
                  />
                </li>
              ))}
            </ul>
          </section>
        ))}
      </div>
      <p className="text-sm text-muted-foreground">另外固定有：{always.join("、")}。</p>
    </div>
  );
}
