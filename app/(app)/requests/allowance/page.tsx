import { redirect } from "next/navigation";
import { todayLocalDate } from "@/lib/daily-log";
import { hasOpenLeaving } from "@/lib/leaving/data";
import { LEAVING_NO_REQUEST } from "@/lib/leaving/types";
import { requirePage } from "@/lib/perms/page";
import { ALLOWANCES, REFER_STAGES, byReceipt, checkAllowance, reasonForEmployee } from "@/lib/requests/allowance";
import { loadAllowanceContext } from "@/lib/requests/data";
import { Crumbs, Empty, yuan } from "../ui";
import { AllowanceList, type AllowanceOption } from "./allowance-list";

export const dynamic = "force-dynamic";

export default async function NewAllowancePage() {
  const { actor } = await requirePage("/requests/allowance");
  const today = todayLocalDate();
  const [ctx, leaving] = await Promise.all([loadAllowanceContext(actor.id, today), hasOpenLeaving(actor.id)]);
  if (ctx && !ctx.rules.allowance_open) redirect("/requests");

  // ⚠ 傳給畫面的只有「可不可以、多少錢」,不符合的原因(門檻)不能帶出去
  const options: AllowanceOption[] = !ctx
    ? []
    : ALLOWANCES.map((a) => {
        const r = checkAllowance(a.key, { person: ctx.person, date: today, eventOn: null, claims: ctx.claims }, ctx.rules);
        const receipt = byReceipt(a.key, ctx.person.office);
        const { refer_3, refer_6, refer_12 } = ctx.rules;
        return {
          key: a.key,
          name: a.name,
          docs: a.docs,
          date: a.date,
          receipt,
          blocked: r.ok ? null : reasonForEmployee(r),
          amount: !r.ok
            ? null
            : a.key === "refer"
              ? `做滿 ${REFER_STAGES.join("、")} 個月各 ${[refer_3, refer_6, refer_12].map((n) => n.toLocaleString("zh-TW")).join("、")} 元`
              : receipt
                ? "照收據核發"
                : yuan(r.amount),
        };
      });

  return (
    <div className="mx-auto max-w-7xl">
      <Crumbs current="申請津貼" />
      <h1 className="mb-5 text-2xl font-semibold text-primary md:text-3xl">申請津貼</h1>
      {!ctx ? (
        <Empty title="你的帳號不在員工名冊裡，請辦公室先到「人員管理」加上" />
      ) : leaving ? (
        <Empty title={LEAVING_NO_REQUEST} />
      ) : (
        <AllowanceList
          options={options}
          today={today}
          friends={ctx.friends.filter((f) => f.active && f.id !== actor.id).map((f) => ({ id: f.id, name: f.name }))}
        />
      )}
    </div>
  );
}
