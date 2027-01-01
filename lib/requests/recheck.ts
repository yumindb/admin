import { taipeiDay } from "@/lib/attendance/punch";
import { checkAllowance, paidAmount } from "./allowance";
import { loadAllowanceContext, type HrRequest } from "./data";

/**
 * 簽津貼的時候再看一次資格:送出以後條件變了(例如公司後來辦了員工旅遊)就不能往下簽,金額變少就用少的。
 * 一律用**申請那天**的日期算:8 月送的學費補助,9 月簽也要過。
 * 介紹獎金不重看(滿幾個月在送出時就定了);員工看得到的那幾種原因(日期、重複申請)送出時擋過,這裡不再擋。
 */
export async function recheckAllowance(
  r: HrRequest,
): Promise<{ ok: true; amount: number } | { ok: false; reason: string }> {
  if (!r.allowance || r.allowance === "refer") return { ok: true, amount: r.amount };
  const date = taipeiDay(r.submitted_at);
  const ctx = await loadAllowanceContext(r.applicant_id, date);
  if (!ctx) return { ok: false, reason: "找不到這位員工" };
  const now = checkAllowance(
    r.allowance,
    { person: ctx.person, date, eventOn: r.event_on, claims: ctx.claims.filter((c) => c.id !== r.id) },
    ctx.rules,
  );
  if (!now.ok) return now.tell ? { ok: true, amount: r.amount } : { ok: false, reason: now.reason };
  const amount = paidAmount(now.amount, r.receipt);
  return { ok: true, amount: amount > 0 ? Math.min(r.amount, amount) : r.amount };
}
