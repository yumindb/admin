import { requirePage } from "@/lib/perms/page";
import { createClient, createServiceClient } from "@/lib/supabase/server";
import { hasPayrollAccess } from "@/lib/payroll/access";
import { loadPayrollSettings } from "@/lib/payroll/settings";
import { NextStepHint } from "@/components/next-step-hint";
import { PayrollSettingsForm } from "./settings-form";

export const dynamic = "force-dynamic";

/**
 * 薪資規則設定頁(office_staff / owner)。
 * 每組規則各自獨立儲存;讀出來的值已經過 zod 補預設,所以 migration 沒跑也有東西可看。
 */
export default async function PayrollSettingsPage() {
  const { actor } = await requirePage("/payroll/settings");

  const supabase = await createClient();
  const [settings, holidaysRes, canEditPay] = await Promise.all([
    loadPayrollSettings(createServiceClient()),
    supabase.from("holidays").select("holiday_date").eq("is_workday", false).limit(1000),
    hasPayrollAccess(actor),
  ]);

  // 預支比例、津貼與進修的門檻、請假給幾成薪與天數上限:看不到薪資金額的人,連資料都不能傳到瀏覽器
  const { requests, training, leave_pay_ratios, leave_limits, ...open } = settings;

  return (
    <div className="mx-auto max-w-7xl">
      <h1 className="mb-2 text-2xl font-semibold text-primary md:text-3xl">薪資規則設定</h1>
      <p className="mb-5 text-sm text-muted-foreground">
        每一組各自儲存。預設值照勞基法一例一休；改了就照改的算，不用改程式、不用重新部署。
      </p>

      <NextStepHint tone="muted" className="mb-6">
        倍率是「時薪 × 倍率」。時薪 = 月薪 ÷ 30 ÷ 每日正常工時（日薪人員 = 日薪 ÷ 每日正常工時）。
        遲到扣款預設關閉 — 裕民目前不扣，機制先留著。
      </NextStepHint>

      <PayrollSettingsForm
        initial={open}
        restricted={canEditPay ? { requests, training, leave_pay_ratios, leave_limits } : null}
        holidays={(holidaysRes.data ?? []).map((h) => h.holiday_date as string)}
        canEditPay={canEditPay}
      />
    </div>
  );
}
