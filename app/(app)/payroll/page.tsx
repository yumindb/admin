import { redirect } from "next/navigation";
import { tryGetActor } from "@/lib/auth/require-role";
import { PAYROLL_MONEY_PERM } from "@/lib/payroll/access";
import { noAccessPath } from "@/lib/perms/page";
import { getPerms } from "@/lib/perms/server";

export const dynamic = "force-dynamic";

/**
 * /payroll 沒有自己的畫面(2026-12-21):每個月的三步與設定都直接排在導覽列的「人事」底下。
 * 這個網址留給「全部功能」的薪資卡片與舊書籤:看得到金額的人到月結,其他人到薪資規則。
 */
export default async function PayrollHomePage() {
  const actor = await tryGetActor();
  if (!actor) redirect("/login");
  const perms = await getPerms(actor);
  if (perms.has(PAYROLL_MONEY_PERM)) redirect("/payroll/close");
  redirect(perms.has("mod.payroll") ? "/payroll/settings" : noAccessPath("mod.payroll"));
}
