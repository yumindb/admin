import Link from "next/link";
import { redirect } from "next/navigation";
import { tryGetActor } from "@/lib/auth/require-role";
import { NextStepHint } from "@/components/next-step-hint";
import { ROLE_LABEL, canApplyLeave, getApprovalChain, leaveDayOf } from "@/lib/leave";
import { canDesignateProxy } from "@/lib/leave-proxy";
import { isProxyFeatureReady, loadProxyCandidates } from "@/lib/logs/proxy";
import { loadMyComp } from "@/lib/overtime/data";
import { LeaveRequestForm } from "./leave-request-form";

export const dynamic = "force-dynamic";

export default async function NewLeavePage({ searchParams }: { searchParams: Promise<{ type?: string }> }) {
  const me = await tryGetActor();
  if (!me) redirect("/login");
  if (!canApplyLeave(me.role)) {
    // owner 不能送 — 引導回列表
    redirect("/leaves");
  }
  const chain = getApprovalChain(me.role);

  // 代理人(migration-2.43):只有工地主任請假要選 — 請假那幾天由現場人員代送施工日誌。
  // migration 還沒跑就不顯示這一欄(選了也存不進去)
  let proxyCandidates: { id: string; name: string }[] | undefined;
  if (canDesignateProxy(me.role)) {
    const [ready, candidates] = await Promise.all([
      isProxyFeatureReady(),
      loadProxyCandidates(),
    ]);
    if (ready) proxyCandidates = candidates;
  }

  // 補休:月薪人員才有(其他人 null,表單就不列這個假別)
  const [comp, sp] = await Promise.all([loadMyComp(me.id), searchParams]);

  return (
    <div className="mx-auto max-w-7xl">
      <nav className="mb-3 text-sm text-muted-foreground">
        <Link href="/leaves" className="hover:text-accent">
          請假
        </Link>
        <span className="mx-1.5">／</span>
        <span>新請假</span>
      </nav>

      <h1 className="mb-5 text-2xl font-semibold text-primary md:text-3xl">
        新請假
      </h1>

      <div className="mb-5">
        <NextStepHint tone="info" title="簽核流程">
          這份申請會送到：
          {chain.map((r, i) => (
            <span key={r}>
              {i > 0 && " → "}
              <span className="font-medium text-foreground">
                {ROLE_LABEL[r]}
              </span>
            </span>
          ))}
          。每一關都通過才算核准；任一關退回，整份就結束，要請假得重新送一份。
          <span className="mt-1.5 block">
            請假一律事先申請；臨時狀況請當下通知主管，並馬上送出這張單。
          </span>
        </NextStepHint>
      </div>

      <LeaveRequestForm
        day={leaveDayOf(me.role)}
        proxyCandidates={proxyCandidates}
        comp={comp}
        initialType={sp.type === "comp" && comp ? "comp" : undefined}
      />
    </div>
  );
}
