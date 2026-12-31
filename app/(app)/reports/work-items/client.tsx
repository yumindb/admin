"use client";

/**
 * 跨案工項報表 client side:
 *   - 案件多選(checkbox 群組)
 *   - 工項名稱搜尋(string includes,大小寫不敏感)
 *   - 進度區間 radio:全部 / <50% / 50-99% / =100% / >100%
 *   - 「下載 Excel」按鈕(把選中的 case ids 傳給 server action)
 */
import { useEffect, useMemo, useState } from "react";
import { usePathname, useSearchParams } from "next/navigation";
import Link from "next/link";
import { CaseFilterChips } from "@/components/case-filter-chips";
import { getCompanyShort } from "@/lib/companies";
import { ExcelDownloadButton } from "@/components/excel-download-button";
import { getCrossCaseSummaryXlsxAction } from "../reports-actions";
import type { CrossCaseSummaryRow } from "@/lib/excel/cross-case-summary";
import { links } from "@/lib/links";

type CaseLite = {
  id: string;
  name: string;
  code: string | null;
  company: string;
};

type PctRange = "all" | "lt50" | "50-99" | "eq100" | "gt100";

const PCT_OPTIONS: { key: PctRange; label: string }[] = [
  { key: "all", label: "全部" },
  { key: "lt50", label: "不到 50%" },
  { key: "50-99", label: "50～99%" },
  { key: "eq100", label: "剛好 100%" },
  { key: "gt100", label: "超過 100%" },
];

/**
 * 一列工項的精簡格式(案件用 cases 的序號)。
 * 正式標單一案上千列,逐列帶案名 / 公司會讓這一頁傳好幾 MB,所以案件資料只傳一次。
 */
export type CompactRow = [
  caseIndex: number,
  id: string,
  code: string | null,
  name: string,
  unit: string | null,
  contractQty: number | null,
  doneQty: number,
  donePct: number | null,
];

/** 一次畫幾列;其餘按「再顯示」才畫(以前一次畫五千多列,手機開不動) */
const PAGE_SIZE = 100;

export function WorkItemsReportClient({
  compactRows,
  cases,
}: {
  compactRows: CompactRow[];
  cases: CaseLite[];
}) {
  const rows = useMemo<CrossCaseSummaryRow[]>(
    () =>
      compactRows.map(([ci, id, code, name, unit, contractQty, doneQty, donePct]) => ({
        caseId: cases[ci].id,
        caseCode: cases[ci].code,
        caseName: cases[ci].name,
        caseCompany: cases[ci].company,
        workItemId: id,
        workItemCode: code,
        workItemName: name,
        workItemUnit: unit,
        contractQty,
        doneQty,
        donePct,
      })),
    [compactRows, cases],
  );
  const sp = useSearchParams();
  const pathname = usePathname();

  // 篩選同步進 URL:每列連到案件/日誌,返回時篩選不歸零。selectedCases 空的 = 全部案件
  const [selectedCases, setSelectedCases] = useState<Set<string>>(() => {
    const validIds = new Set(cases.map((c) => c.id));
    return new Set((sp.get("cases") ?? "").split(",").filter((id) => validIds.has(id)));
  });
  const [search, setSearch] = useState(() => sp.get("q") ?? "");
  const [pctRange, setPctRange] = useState<PctRange>(() => {
    const v = sp.get("pct");
    return PCT_OPTIONS.some((o) => o.key === v) ? (v as PctRange) : "all";
  });

  useEffect(() => {
    const t = setTimeout(() => {
      const next = new URLSearchParams(sp.toString());
      const setOrDel = (k: string, v: string) =>
        v ? next.set(k, v) : next.delete(k);
      setOrDel("q", search.trim());
      setOrDel("pct", pctRange === "all" ? "" : pctRange);
      setOrDel("cases", [...selectedCases].join(","));
      if (next.toString() === sp.toString()) return;
      const qs = next.toString();
      // shallow update(見 unsigned/client.tsx 同處註解):不重跑 server page
      window.history.replaceState(null, "", qs ? `${pathname}?${qs}` : pathname);
    }, 300); // 搜尋打字即濾,debounce 避免每個字元都 replace
    return () => clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [search, pctRange, selectedCases]);

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    return rows.filter((r) => {
      if (selectedCases.size > 0 && !selectedCases.has(r.caseId)) return false;
      if (q) {
        const hay = `${r.workItemName} ${r.workItemCode ?? ""}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      const pct = r.donePct;
      switch (pctRange) {
        case "lt50":
          if (pct === null || pct >= 50) return false;
          break;
        case "50-99":
          if (pct === null || pct < 50 || pct >= 100) return false;
          break;
        case "eq100":
          if (pct === null || Math.round(pct) !== 100) return false;
          break;
        case "gt100":
          if (pct === null || pct <= 100) return false;
          break;
        case "all":
        default:
          break;
      }
      return true;
    });
  }, [rows, selectedCases, search, pctRange]);

  // 換篩選條件就從頭顯示(render 期間調整 state,不用 effect)
  const [limit, setLimit] = useState(PAGE_SIZE);
  const [lastFiltered, setLastFiltered] = useState(filtered);
  if (filtered !== lastFiltered) {
    setLastFiltered(filtered);
    setLimit(PAGE_SIZE);
  }
  const shown = filtered.slice(0, limit);
  const rest = filtered.length - shown.length;

  return (
    <>
      {/* 篩選區 */}
      <div className="mb-5 space-y-3 rounded-lg border border-border bg-card p-4 md:p-5">
        {/* 案件多選 */}
        <div>
          <div className="mb-2 text-sm font-medium text-primary">案件</div>
          <CaseFilterChips cases={cases} selected={selectedCases} onChange={setSelectedCases} />
        </div>

        {/* 搜尋 + 進度 */}
        <div className="grid gap-3 md:grid-cols-2">
          <label className="flex flex-col">
            <span className="mb-1 text-sm font-medium text-primary">
              工項名稱
            </span>
            <input
              type="text"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="輸入關鍵字（EMT、PVC、E19…）"
              className="h-10 rounded-md border border-border bg-white px-3 text-sm focus:border-accent focus:outline-none"
            />
          </label>
          <div>
            <div className="mb-1 text-sm font-medium text-primary">完成比例</div>
            <div className="flex flex-wrap gap-1.5">
              {PCT_OPTIONS.map((o) => {
                const active = o.key === pctRange;
                return (
                  <button
                    key={o.key}
                    type="button"
                    onClick={() => setPctRange(o.key)}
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
      </div>

      {/* 操作列 */}
      <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
        <div className="text-sm text-muted-foreground">
          {filtered.length === rows.length
            ? `共 ${rows.length.toLocaleString("zh-TW")} 項`
            : `符合 ${filtered.length.toLocaleString("zh-TW")} 項（共 ${rows.length.toLocaleString("zh-TW")} 項）`}
          {rest > 0 && `，先列出前 ${shown.length} 項`}
        </div>
        <ExcelDownloadButton
          label="下載 Excel"
          size="lg"
          variant="outline"
          onFetch={() =>
            getCrossCaseSummaryXlsxAction(
              // 沒點案件 = 畫面上這些全部(空陣列在 action 裡是「不篩」,會連其他狀態的案件一起下載)
              selectedCases.size > 0 ? [...selectedCases] : cases.map((c) => c.id),
            )
          }
        />
      </div>

      {/* 表格 */}
      {filtered.length === 0 ? (
        <div className="rounded-lg border border-dashed border-border bg-card px-6 py-12 text-center text-sm text-muted-foreground">
          沒有符合條件的工項
        </div>
      ) : (
        <div className="overflow-x-auto rounded-lg border border-border bg-card">
          <table className="min-w-full text-sm">
            <thead>
              <tr className="bg-primary text-primary-foreground">
                <Th className="min-w-[3rem] whitespace-nowrap">公司</Th>
                <Th className="min-w-[8rem] break-keep">案件</Th>
                <Th className="min-w-[4rem] whitespace-nowrap">編碼</Th>
                <Th className="min-w-[8rem] break-keep">工項</Th>
                <Th className="min-w-[3.5rem] whitespace-nowrap">單位</Th>
                <Th align="right" className="min-w-[4rem] whitespace-nowrap">契約量</Th>
                <Th align="right" className="min-w-[5rem] whitespace-nowrap">累計完成</Th>
                <Th align="right" className="min-w-[4rem] whitespace-nowrap">完成 %</Th>
              </tr>
            </thead>
            <tbody>
              {shown.map((r) => {
                const overshoot = r.donePct !== null && r.donePct > 100;
                return (
                  <tr
                    key={`${r.caseId}-${r.workItemId}`}
                    className="border-b border-border"
                  >
                    <Td className="whitespace-nowrap">{r.caseCompany ? getCompanyShort(r.caseCompany) : "—"}</Td>
                    <Td className="break-keep">
                      <Link
                        href={links.case(r.caseId)}
                        className="text-foreground hover:text-accent hover:underline underline-offset-2"
                      >
                        {r.caseName}
                      </Link>
                    </Td>
                    <Td className="whitespace-nowrap">{r.workItemCode ?? "—"}</Td>
                    <Td className="break-keep">{r.workItemName}</Td>
                    <Td className="whitespace-nowrap">{r.workItemUnit ?? "—"}</Td>
                    <Td align="right" className="whitespace-nowrap">
                      {r.contractQty !== null ? r.contractQty : "—"}
                    </Td>
                    <Td align="right" className="whitespace-nowrap">{r.doneQty}</Td>
                    <Td align="right" className="whitespace-nowrap">
                      {r.donePct === null ? (
                        "—"
                      ) : (
                        <span className={overshoot ? "text-destructive" : ""}>
                          {r.donePct}%
                        </span>
                      )}
                    </Td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
      {rest > 0 && (
        <div className="mt-4 text-center">
          <button
            type="button"
            onClick={() => setLimit((n) => n + PAGE_SIZE)}
            className="h-11 rounded-md border border-border bg-white px-5 text-sm font-medium text-primary hover:border-accent"
          >
            再顯示 {Math.min(PAGE_SIZE, rest)} 項（還有 {rest.toLocaleString("zh-TW")} 項）
          </button>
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
      className={`h-11 px-3 align-middle ${
        align === "right" ? "text-right tabular-nums" : ""
      } ${className}`}
    >
      {children}
    </td>
  );
}
