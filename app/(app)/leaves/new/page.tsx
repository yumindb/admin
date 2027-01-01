import Link from "next/link";
import { canDesignateProxy } from "@/lib/leave-proxy";
import { loadAgents, loadLastPhone, loadLeaveContext, loadLeaveRoute } from "@/lib/leaves/data";
import { typesFor } from "@/lib/leaves/rules";
import { isProxyFeatureReady, loadProxyCandidates } from "@/lib/logs/proxy";
import { OVERTIME_STEP_LABEL } from "@/lib/overtime/form";
import { requirePage } from "@/lib/perms/page";
import type { LeaveType } from "@/lib/types";
import { LeaveRequestForm } from "./leave-request-form";

export const dynamic = "force-dynamic";

export default async function NewLeavePage({ searchParams }: { searchParams: Promise<{ type?: string }> }) {
  const { actor } = await requirePage("/leaves/new");
  // 工地主任請假那幾天,由現場人員代送施工日誌
  const wantsProxy = canDesignateProxy(actor.role);
  const [sp, ctx, agents, lastPhone, route, proxies] = await Promise.all([
    searchParams,
    loadLeaveContext(actor.id),
    loadAgents(actor.id),
    loadLastPhone(actor.id),
    loadLeaveRoute(actor.id),
    wantsProxy ? isProxyFeatureReady().then((ready) => (ready ? loadProxyCandidates() : undefined)) : undefined,
  ]);
  const preset = ctx && typesFor(ctx.rules.payType).find((t) => t === sp.type);

  return (
    <div className="mx-auto max-w-7xl">
      <nav className="mb-3 text-sm text-muted-foreground">
        <Link href="/leaves" className="hover:text-accent">
          請假
        </Link>
        <span className="mx-1.5">／</span>
        <span>我要請假</span>
      </nav>
      <h1 className="mb-2 text-2xl font-semibold text-primary md:text-3xl">我要請假</h1>
      <p className="mb-6 text-base text-foreground">請假一律事先申請。臨時有狀況，當下先通知主管並送出申請。</p>
      {ctx ? (
        // ⚠ 天數上限與給薪比例(rules.limits、settings)不能傳到瀏覽器
        <LeaveRequestForm
          ctx={{ payType: ctx.rules.payType, holidays: ctx.rules.holidays, dayOffs: ctx.rules.dayOffs }}
          today={ctx.rules.today}
          selfPlan={ctx.settings.day_off.self_plan}
          work={ctx.rules.work}
          annual={ctx.rules.payType === "monthly" ? ctx.rules.annual : null}
          comp={ctx.rules.comp}
          phone={ctx.person.phone ?? lastPhone ?? ""}
          agents={agents}
          proxies={proxies}
          route={route.map((r) => `${OVERTIME_STEP_LABEL[r.step]}${r.names.length > 0 ? `（${r.names.join("、")}）` : ""}`)}
          initialType={(preset as LeaveType | undefined) ?? null}
        />
      ) : (
        <p className="rounded-lg border border-dashed border-border bg-card px-5 py-10 text-center text-base text-foreground">
          你的帳號不在員工名冊裡，請辦公室先到「人員管理」加上
        </p>
      )}
    </div>
  );
}
