"use client";

/**
 * 合約外／未簽約報表(client filter)。
 *
 * 篩選:
 *   - 日期區間(from / to)
 *   - 案件多選
 *   - 狀態(全部 / 待報價 / 已報價 / 合約外 = 已簽追加合約)
 *   - period=month 預設把 from/to 設為本月
 */
import Link from "next/link";
import { useEffect, useMemo, useState } from "react";
import { usePathname, useSearchParams } from "next/navigation";
import { formatDateTW } from "@/lib/datetime";
import { CaseFilterChips } from "@/components/case-filter-chips";
import { getCompanyShort } from "@/lib/companies";
import { links } from "@/lib/links";

export type UnsignedState = "pending" | "quoted" | "signed";

export type UnsignedRow = {
  key: string;
  /** 待報價 → 已報價 → 合約外(已打包成追加合約) */
  state: UnsignedState;
  /** 只有舊格式的日誌才有 */
  logId: string | null;
  logDate: string;
  caseId: string;
  caseName: string;
  caseCompany: string;
  /** 誰登記的 */
  personName: string;
  name: string;
  unit: string | null;
  qty: number | null;
  headcount: number | null;
  location: string | null;
  requestedBy: string | null;
  category: string | null;       // 點工 / 變更追加（只有舊格式的日誌才有）
  quoteAmount: number | null;
  reason: string | null;
};

type CaseLite = {
  id: string;
  name: string;
  code: string | null;
  company: string;
};

type StateFilter = "all" | UnsignedState;

const STATE_OPTIONS: { key: StateFilter; label: string }[] = [
  { key: "all", label: "全部" },
  { key: "pending", label: "待報價" },
  { key: "quoted", label: "已報價，還沒簽" },
  { key: "signed", label: "合約外（已簽）" },
];

const STATE_BADGE: Record<UnsignedState, { label: string; cls: string }> = {
  pending: { label: "待報價", cls: "border-danger-line bg-danger-soft text-destructive" },
  quoted: { label: "已報價", cls: "border-warning-line bg-warning-soft text-warning-strong" },
  signed: { label: "合約外", cls: "border-success-line bg-success-soft text-success" },
};

function getMonthRange(): { from: string; to: string } {
  const fmt = new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Taipei",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  });
  const today = fmt.format(new Date()); // YYYY-MM-DD
  const [y, m] = today.split("-");
  const from = `${y}-${m}-01`;
  return { from, to: today };
}

export function UnsignedReportClient({
  rows,
  cases,
  initialPeriod,
}: {
  rows: UnsignedRow[];
  cases: CaseLite[];
  initialPeriod: "all" | "month";
}) {
  const sp = useSearchParams();
  const pathname = usePathname();

  // 篩選同步進 URL:每列都是連到日誌/案件的 Link,點進明細再返回,
  // 月底核對到一半的篩選不能歸零。selectedCases 空的 = 全部案件
  const initRange = initialPeriod === "month" ? getMonthRange() : null;
  const [from, setFrom] = useState<string>(
    () => sp.get("from") ?? initRange?.from ?? "",
  );
  const [to, setTo] = useState<string>(() => sp.get("to") ?? initRange?.to ?? "");
  const [selectedCases, setSelectedCases] = useState<Set<string>>(() => {
    const validIds = new Set(cases.map((c) => c.id));
    return new Set((sp.get("cases") ?? "").split(",").filter((id) => validIds.has(id)));
  });
  const [state, setState] = useState<StateFilter>(() => {
    const v = sp.get("state");
    return STATE_OPTIONS.some((o) => o.key === v) ? (v as StateFilter) : "all";
  });

  useEffect(() => {
    const next = new URLSearchParams(sp.toString());
    const setOrDel = (k: string, v: string) =>
      v ? next.set(k, v) : next.delete(k);
    setOrDel("from", from);
    setOrDel("to", to);
    setOrDel("state", state === "all" ? "" : state);
    setOrDel("cases", [...selectedCases].join(","));
    if (next.toString() === sp.toString()) return;
    const qs = next.toString();
    // shallow update:篩選是純 client 過濾,router.replace 會重跑 server page
    // (這頁是 fetchAllRows 全表撈),每勾一個 checkbox 打一次 DB 太貴。
    // history.replaceState 有跟 Next router 整合,useSearchParams 會同步。
    window.history.replaceState(null, "", qs ? `${pathname}?${qs}` : pathname);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [from, to, state, selectedCases]);

  const filtered = useMemo(() => {
    return rows.filter((r) => {
      if (from && r.logDate < from) return false;
      if (to && r.logDate > to) return false;
      if (selectedCases.size > 0 && !selectedCases.has(r.caseId)) return false;
      if (state !== "all" && r.state !== state) return false;
      return true;
    });
  }, [rows, from, to, selectedCases, state]);

  const totalQuote = filtered.reduce(
    (sum, r) => sum + (r.quoteAmount ?? 0),
    0,
  );

  return (
    <>
      {/* 篩選 */}
      <div className="mb-5 space-y-3 rounded-lg border border-border bg-card p-4 md:p-5">
        <div className="grid gap-3 md:grid-cols-3">
          <label className="flex flex-col">
            <span className="mb-1 text-sm font-medium text-primary">起</span>
            <input
              type="date"
              value={from}
              onChange={(e) => setFrom(e.target.value)}
              className="h-10 rounded-md border border-border bg-white px-3 text-sm focus:border-accent focus:outline-none"
            />
          </label>
          <label className="flex flex-col">
            <span className="mb-1 text-sm font-medium text-primary">迄</span>
            <input
              type="date"
              value={to}
              onChange={(e) => setTo(e.target.value)}
              className="h-10 rounded-md border border-border bg-white px-3 text-sm focus:border-accent focus:outline-none"
            />
          </label>
          <div>
            <div className="mb-1 text-sm font-medium text-primary">狀態</div>
            <div className="flex flex-wrap gap-1.5">
              {STATE_OPTIONS.map((o) => {
                const active = o.key === state;
                return (
                  <button
                    key={o.key}
                    type="button"
                    onClick={() => setState(o.key)}
                    className={`rounded-full border px-3 py-1 text-xs transition-colors ${
                      active
                        ? "border-primary bg-primary text-primary-foreground"
                        : "border-border bg-white text-foreground hover:border-accent"
                    }`}
                  >
                    {o.label}
                  </button>
                );
              })}
            </div>
          </div>
        </div>

        {/* 案件多選 */}
        <div>
          <div className="mb-2 text-sm font-medium text-primary">案件</div>
          <CaseFilterChips cases={cases} selected={selectedCases} onChange={setSelectedCases} />
        </div>
      </div>

      {/* 統計列 */}
      <div className="mb-3 flex flex-wrap items-center justify-between gap-2 text-sm">
        <span className="text-muted-foreground">
          {filtered.length === rows.length
            ? `共 ${rows.length} 筆`
            : `符合 ${filtered.length} 筆（共 ${rows.length} 筆）`}
        </span>
        {totalQuote > 0 && (
          <span className="rounded-md border border-border bg-surface px-3 py-1.5 text-foreground">
            報價金額合計：
            <span className="ml-1.5 font-semibold tabular-nums text-primary">
              ${totalQuote.toLocaleString("en-US")}
            </span>
          </span>
        )}
      </div>

      {/* 表格 */}
      {filtered.length === 0 ? (
        <div className="rounded-lg border border-dashed border-border bg-card px-6 py-12 text-center text-sm text-muted-foreground">
          沒有符合條件的項目
        </div>
      ) : (
        <div className="overflow-x-auto rounded-lg border border-border bg-card">
          <table className="min-w-full text-sm">
            <thead>
              <tr className="bg-primary text-primary-foreground">
                <Th className="min-w-[5.5rem] whitespace-nowrap">日期</Th>
                <Th className="min-w-[3rem] whitespace-nowrap">公司</Th>
                <Th className="min-w-[8rem] break-keep">案件</Th>
                <Th className="min-w-[5rem] break-keep">登記的人</Th>
                <Th className="min-w-[4.5rem] whitespace-nowrap">狀態</Th>
                <Th className="min-w-[8rem] break-keep">項目</Th>
                <Th align="right" className="min-w-[4rem] whitespace-nowrap">數量</Th>
                <Th align="right" className="min-w-[5rem] whitespace-nowrap">報價金額</Th>
                <Th className="min-w-[6rem] break-keep">備註</Th>
              </tr>
            </thead>
            <tbody>
              {filtered.map((r) => (
                <tr
                  key={r.key}
                  className="border-b border-border"
                >
                  <Td>
                    {r.logId ? (
                      <Link
                        href={links.log(r.logId)}
                        className="text-accent underline-offset-2 hover:underline"
                      >
                        {formatDateTW(r.logDate)}
                      </Link>
                    ) : (
                      <span className="whitespace-nowrap">{formatDateTW(r.logDate)}</span>
                    )}
                  </Td>
                  <Td className="whitespace-nowrap">
                    {r.caseCompany ? getCompanyShort(r.caseCompany) : "—"}
                  </Td>
                  <Td>
                    <Link
                      href={links.case(r.caseId)}
                      className="block text-foreground hover:text-accent hover:underline underline-offset-2"
                    >
                      {r.caseName}
                    </Link>
                  </Td>
                  <Td className="whitespace-nowrap">{r.personName}</Td>
                  <Td>
                    <span
                      className={`whitespace-nowrap rounded-full border px-2 py-0.5 text-[11px] ${STATE_BADGE[r.state].cls}`}
                    >
                      {STATE_BADGE[r.state].label}
                    </span>
                  </Td>
                  <Td>{r.name || "—"}</Td>
                  <Td align="right">
                    {r.qty !== null ? (
                      <>
                        {r.qty}
                        {r.unit && <span className="ml-0.5 text-xs text-muted-foreground">{r.unit}</span>}
                      </>
                    ) : (
                      "—"
                    )}
                  </Td>
                  <Td align="right">
                    {r.quoteAmount !== null && r.quoteAmount > 0
                      ? `$${r.quoteAmount.toLocaleString("en-US")}`
                      : "—"}
                  </Td>
                  <Td>
                    {r.reason || r.location || r.requestedBy || r.category || r.headcount ? (
                      <div className="space-y-0.5 text-xs">
                        {(r.category || r.headcount) && (
                          <div>
                            {[r.category, r.headcount ? `${r.headcount} 人` : null].filter(Boolean).join("・")}
                          </div>
                        )}
                        {r.reason && <div>{r.reason}</div>}
                        {r.location && (
                          <div className="text-muted-foreground">
                            位置：{r.location}
                          </div>
                        )}
                        {r.requestedBy && (
                          <div className="text-muted-foreground">
                            甲方交辦：{r.requestedBy}
                          </div>
                        )}
                      </div>
                    ) : (
                      "—"
                    )}
                  </Td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </>
  );
}

function Th({
  children,
  align = "left",
  className = "",
}: {
  children: React.ReactNode;
  align?: "left" | "right";
  className?: string;
}) {
  return (
    <th
      className={`h-11 px-3 text-xs font-medium tracking-wider ${
        align === "right" ? "text-right" : "text-left"
      } ${className}`}
    >
      {children}
    </th>
  );
}

function Td({
  children,
  align = "left",
  className = "",
}: {
  children: React.ReactNode;
  align?: "left" | "right";
  className?: string;
}) {
  return (
    <td
      className={`h-11 px-3 align-top py-2 ${
        align === "right" ? "text-right tabular-nums" : ""
      } ${className}`}
    >
      {children}
    </td>
  );
}
