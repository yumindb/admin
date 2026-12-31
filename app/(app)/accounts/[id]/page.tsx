import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { Check } from "lucide-react";
import { loadAdminPeople } from "@/lib/admin/people-query";
import { overrideSummary, personAccess } from "@/lib/admin/perm-view";
import { loadEmployeeNames } from "@/lib/employees";
import { links } from "@/lib/links";
import { ROLE_LABEL } from "@/lib/monitor/labels";
import { Button } from "@/components/ui/button";
import { requireAdminConsole } from "@/app/(app)/admin/admin-ui";
import { PermSwitch } from "./perm-switch";

export const dynamic = "force-dynamic";

/** /accounts/[id] — 某個人能用哪些功能;可以單獨調整的放最上面 */
export default async function AdminPersonPage({ params }: { params: Promise<{ id: string }> }) {
  const { actor, systemAdmin } = await requireAdminConsole();
  const { id } = await params;
  const person = (await loadAdminPeople()).find((p) => p.id === id);
  if (!person) {
    // 網站動態會連到這裡;那個人可能是沒有帳號的員工(排班、點名的對象)
    if ((await loadEmployeeNames([id])).has(id)) redirect("/staff");
    notFound();
  }

  const { adjustable, zones } = personAccess({
    actor: { id: actor.id, role: actor.role },
    target: { id: person.id, role: person.role },
    overrides: person.overrides,
    systemAdmin: person.systemAdmin,
  });
  const roleLabel = ROLE_LABEL[person.role] ?? person.role;
  // 整頁都不能改(自己的、不是核定人)→ 講一次就好,不要每列重複
  const pageLock =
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
          {overrideSummary(person.overrides) ?? "照角色，沒有個人調整"}
        </span>
        {systemAdmin && (
          <Button asChild variant="outline" className="ml-auto">
            <Link href={links.timeline(person.id)}>使用足跡</Link>
          </Button>
        )}
      </div>

      <section className="mb-8">
        <h2 className="mb-2 font-semibold text-primary">可以單獨調整</h2>
        {pageLock && <p className="mb-2 text-sm text-muted-foreground">{pageLock}</p>}
        <ul className="divide-y divide-divider rounded-md border border-border bg-card">
          {adjustable.map((r) => (
            <li key={r.key} className="flex flex-wrap items-center gap-x-4 gap-y-3 px-4 py-3.5">
              <div className="min-w-0 flex-1 basis-64">
                <p className="font-medium text-foreground">
                  {r.label}
                  <span
                    className={`ml-2 text-sm font-normal ${r.effective ? "text-success-strong" : "text-muted-foreground"}`}
                  >
                    {r.effective ? "可以用" : "不能用"}
                  </span>
                </p>
                <p className="text-sm text-muted-foreground">{r.desc}</p>
              </div>
              {r.choices.length > 0 ? (
                <PermSwitch
                  userId={person.id}
                  userName={person.name}
                  permKey={r.key}
                  label={r.label}
                  byRole={r.byRole}
                  current={r.current}
                  choices={r.choices}
                />
              ) : (
                !pageLock && <span className="text-sm text-muted-foreground">{r.locked}</span>
              )}
            </li>
          ))}
        </ul>
      </section>

      <section>
        <h2 className="mb-2 font-semibold text-primary">照「{roleLabel}」的功能</h2>
        <div className="divide-y divide-divider rounded-md border border-border bg-card">
          {zones.map((z) => (
            <div key={z.zone} className="grid gap-x-4 gap-y-2 px-4 py-3.5 md:grid-cols-[7rem_1fr]">
              <p className="text-sm text-muted-foreground md:pt-1">{z.label}</p>
              <ul className="flex flex-wrap gap-2">
                {z.modules.map((m) => {
                  const actions = m.actions.filter((a) => a.open).map((a) => a.label);
                  return (
                    <li
                      key={m.key}
                      className={`inline-flex min-h-8 items-center gap-1.5 rounded-md border px-2.5 py-1 text-sm ${
                        m.open
                          ? "border-border bg-surface text-foreground"
                          : "border-dashed border-border-strong text-muted-foreground"
                      }`}
                    >
                      {m.open && <Check className="size-3.5 shrink-0 text-success" aria-hidden />}
                      <span>
                        {m.title}
                        {!m.open && <span className="sr-only">（不能用）</span>}
                        {actions.length > 0 && <span className="text-muted-foreground">：{actions.join("、")}</span>}
                      </span>
                    </li>
                  );
                })}
              </ul>
            </div>
          ))}
        </div>
        <p className="mt-2 text-sm text-muted-foreground">打勾＝可以用，虛線＝不能用。要換角色請到帳號管理。</p>
      </section>
    </div>
  );
}
