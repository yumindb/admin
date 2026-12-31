import Link from "next/link";
import { ArrowRight } from "lucide-react";
import { loadCaseVendorPayments } from "@/lib/finance/case-payments";
import type { ClaimsSummary } from "@/lib/finance/claims-summary";

/**
 * 案件頁的「付款給廠商」:這個案件在財務系統裡付給廠商的合計。
 *
 * 只有有財務系統權限的人看得到(loadCaseVendorPayments 自己驗);其他人這一塊不存在。
 * 數字跟財務系統「請款輸入」頁最上面那五張卡同一套算法(lib/finance/claims-summary.ts);
 * 只有一處換了講法:他的「累計實付」包含還沒付的,這裡拆成「已付款」與「待付款」。
 * 放在 <Suspense> 裡,不拖慢案件頁其他部分。
 */

const money = (n: number) => Math.round(n).toLocaleString("en-US");

export async function CaseVendorPayments({ caseName }: { caseName: string }) {
  const result = await loadCaseVendorPayments(caseName);
  if (!result) return null;

  return (
    <div className="mt-10">
      <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
        <h2 className="text-lg font-semibold text-primary md:text-xl">
          付款給廠商
          <span className="ml-2 text-sm font-normal text-muted-foreground">
            來自財務系統的廠商請款
          </span>
        </h2>
        <Link
          href="/finance"
          className="inline-flex min-h-11 items-center gap-1 text-sm text-accent underline-offset-2 hover:underline md:min-h-0"
        >
          到財務系統看明細 <ArrowRight className="size-4" />
        </Link>
      </div>

      {!result.ok ? (
        <p className="rounded-md border border-border border-l-4 border-l-warning bg-card px-4 py-3 text-sm text-muted-foreground">
          財務資料現在讀不到，請晚一點再試；案件的其他內容不受影響。
        </p>
      ) : result.summary.count === 0 ? (
        <div className="rounded-md border border-border bg-card px-4 py-3 text-sm text-muted-foreground">
          <p>
            財務系統裡還沒有這個案件的廠商請款。在「請款輸入」把案場選成「{caseName}」，登打之後這裡就會有數字。
          </p>
          {result.unlinked.length > 0 && (
            <p className="mt-2">
              財務那邊有 {result.unlinked.length} 個案場名稱對不到任何案件（名稱要跟案件名稱一模一樣才對得起來）：
              <span className="text-foreground">{result.unlinked.join("、")}</span>
            </p>
          )}
        </div>
      ) : (
        <Summary s={result.summary} />
      )}
    </div>
  );
}

function Summary({ s }: { s: ClaimsSummary }) {
  const advanceTouched = s.advancePaid !== 0 || s.advanceRequested !== 0;
  return (
    <>
      <div className="grid grid-cols-2 gap-3 md:grid-cols-3 xl:grid-cols-5">
        <Card label="累計計價" value={money(s.cost)} hint="工程款成本，含稅" />
        <Card label="已付款" value={money(s.paid)} hint="已經付出去的現金" />
        <Card
          label="簽核中或待付款"
          value={`${s.wait} 筆`}
          hint={s.wait ? `共 ${money(s.unpaid)}` : "都付清了"}
          tone={s.wait ? "warning" : undefined}
        />
        <Card
          label="保留款待退"
          value={money(s.retention)}
          hint={
            s.retentionRequested
              ? `其中 ${money(s.retentionRequested)} 已申請退還`
              : "扣在我們這邊、之後要退的"
          }
        />
        <Card
          label="預付款／訂金未扣回"
          value={money(s.advanceOpen)}
          hint={
            advanceTouched
              ? `已支付 ${money(s.advancePaid)}；確認扣回 ${money(s.advanceUsed)}、預計扣回 ${money(s.advancePlanned)}` +
                (s.advanceRequested ? `；申請中 ${money(s.advanceRequested)}` : "")
              : "沒有預付款或訂金"
          }
        />
      </div>

      <div className="mt-4 overflow-x-auto rounded-md border border-border bg-card">
        <table className="w-full min-w-[560px] text-sm">
          <thead>
            <tr className="border-b border-border bg-surface text-left text-xs text-muted-foreground">
              <th className="px-3 py-2 font-medium">廠商</th>
              <th className="px-3 py-2 text-right font-medium">計價單</th>
              <th className="px-3 py-2 text-right font-medium">累計計價</th>
              <th className="px-3 py-2 text-right font-medium">已付款</th>
              <th className="px-3 py-2 text-right font-medium">待付款</th>
              <th className="px-3 py-2 text-right font-medium">保留款</th>
            </tr>
          </thead>
          <tbody>
            {s.vendors.map((v) => (
              <tr key={v.vendor} className="border-b border-border last:border-b-0">
                <td className="px-3 py-2">{v.vendor}</td>
                <td className="px-3 py-2 text-right tabular-nums">{v.count} 張</td>
                <td className="px-3 py-2 text-right tabular-nums">{money(v.cost)}</td>
                <td className="px-3 py-2 text-right tabular-nums">{money(v.paid)}</td>
                <td className="px-3 py-2 text-right tabular-nums">
                  {v.wait ? (
                    <span className="text-warning-strong">
                      {money(v.unpaid)}
                      <span className="ml-1 text-xs">（{v.wait} 張）</span>
                    </span>
                  ) : (
                    <span className="text-muted-foreground">—</span>
                  )}
                </td>
                <td className="px-3 py-2 text-right tabular-nums">
                  {v.retention ? money(v.retention) : <span className="text-muted-foreground">—</span>}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      <p className="mt-2 text-xs text-muted-foreground">
        跟財務系統「請款輸入」頁最上面的數字同一套算法（那一頁的「累計實付」＝這裡的已付款＋待付款），作廢的計價單不算。
        只有開通財務系統的人看得到這一塊。
      </p>
    </>
  );
}

function Card({
  label,
  value,
  hint,
  tone,
}: {
  label: string;
  value: string;
  hint: string;
  tone?: "warning";
}) {
  return (
    <div
      className={`rounded-md border border-border border-t-2 bg-card px-4 py-3 ${
        tone === "warning" ? "border-t-warning" : "border-t-primary"
      }`}
    >
      <div className="text-xs text-muted-foreground">{label}</div>
      <div className="mt-1 text-xl font-semibold tabular-nums text-primary">{value}</div>
      <div className="mt-1 text-xs leading-5 text-muted-foreground">{hint}</div>
    </div>
  );
}

/** 資料還在讀的時候占位(高度跟五張卡差不多,讀完不會整頁跳一下) */
export function CaseVendorPaymentsFallback() {
  return (
    <div className="mt-10">
      <h2 className="mb-4 text-lg font-semibold text-primary md:text-xl">付款給廠商</h2>
      <div className="h-24 animate-pulse rounded-md border border-border bg-card" />
    </div>
  );
}
