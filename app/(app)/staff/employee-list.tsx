"use client";

import Link from "next/link";
import { useState } from "react";
import { ChevronDown, ChevronRight, Plus, Search } from "lucide-react";
import { PayModal, PaySummary } from "@/components/payroll/pay-modal";
import { Button } from "@/components/ui/button";
import { getCompanyShort } from "@/lib/companies";
import type { PayProfile } from "@/lib/payroll/pay-profiles";
import { JOB_LABEL, JOB_ROLES } from "@/lib/staff/employees";
import type { UserRole } from "@/lib/types";
import { EmployeeModal } from "./employee-modal";

export type EmployeeRow = {
  id: string;
  name: string;
  /** 職務(不是帳號的角色) */
  role: UserRole;
  company: string | null;
  phone: string | null;
  hiredOn: string | null;
  leftOn: string | null;
  note: string | null;
  isActive: boolean;
  /** 登入帳號;null = 沒有 */
  account: { username: string; isActive: boolean } | null;
  /** 看不到薪資金額的人一律空的 */
  payHistory: PayProfile[];
};

export type AccountOption = {
  id: string;
  name: string;
  role: UserRole;
  phone: string | null;
  company: string | null;
  hint: string;
};

type Dialog = { kind: "new" } | { kind: "edit"; row: EmployeeRow } | { kind: "pay"; row: EmployeeRow } | null;

const day = (d: string | null) => (d ? d.replaceAll("-", "/") : "—");
const BTN =
  "inline-flex min-h-11 items-center whitespace-nowrap rounded-md border border-border bg-card px-3 text-sm hover:border-accent hover:text-accent md:min-h-8 md:px-2.5";

export function EmployeeList({
  rows,
  freeAccounts,
  payrollAccess,
  loadError,
}: {
  rows: EmployeeRow[];
  freeAccounts: AccountOption[];
  payrollAccess: boolean;
  loadError: string | null;
}) {
  const [dialog, setDialog] = useState<Dialog>(null);
  const [q, setQ] = useState("");
  const [pick, setPick] = useState("");
  const [leftOpen, setLeftOpen] = useState(false);

  const active = rows.filter((r) => r.isActive);
  const words = q.toLowerCase().split(/\s+/).filter(Boolean);
  const found = (r: EmployeeRow) =>
    words.every((w) =>
      `${r.name} ${r.phone ?? ""} ${r.company ?? ""} ${r.account?.username ?? ""}`.toLowerCase().includes(w),
    );
  const inPick = (r: EmployeeRow) => pick === "" || (pick === "no-account" ? !r.account : r.role === pick);
  const shown = active.filter((r) => inPick(r) && found(r));
  const left = rows.filter((r) => !r.isActive && found(r));
  const showLeft = leftOpen || q !== "";

  const chips = [
    { key: "", label: "全部", n: active.length },
    ...(["owner", "reviewer", ...[...JOB_ROLES].reverse()] as UserRole[]).map((role) => ({
      key: role as string,
      label: JOB_LABEL[role],
      n: active.filter((r) => r.role === role).length,
    })),
    { key: "no-account", label: "沒有帳號", n: active.filter((r) => !r.account).length },
  ].filter((c) => c.key === "" || c.n > 0);

  const list = (people: EmployeeRow[]) => (
    <People
      people={people}
      payrollAccess={payrollAccess}
      onEdit={(row) => setDialog({ kind: "edit", row })}
      onPay={(row) => setDialog({ kind: "pay", row })}
    />
  );

  return (
    <div className="mx-auto max-w-7xl">
      <div className="mb-5 flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="text-2xl font-semibold text-primary md:text-3xl">人員管理</h1>
          <p className="mt-1.5 text-base text-muted-foreground">
            全部員工，沒有登入帳號的也在這裡。在職 {active.length} 人。
          </p>
        </div>
        <Button size="lg" onClick={() => setDialog({ kind: "new" })}>
          <Plus className="size-4" /> 新增員工
        </Button>
      </div>

      {loadError && (
        <p className="mb-4 rounded-md border border-border border-l-4 border-l-warning bg-card px-4 py-3 text-sm">{loadError}</p>
      )}

      <div className="mb-3 flex flex-wrap items-center gap-x-4 gap-y-3">
        <label className="relative w-full md:w-72">
          <Search className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" />
          <input
            type="search"
            value={q}
            onChange={(e) => setQ(e.target.value)}
            placeholder="搜尋姓名、電話、帳號"
            aria-label="搜尋姓名、電話、帳號"
            className="h-11 w-full rounded-md border border-border bg-card pl-9 pr-3 text-base outline-none focus-visible:border-accent focus-visible:ring-2 focus-visible:ring-accent/30"
          />
        </label>
        <div className="flex flex-wrap items-center gap-2">
          {chips.map((c) => (
            <button
              key={c.key}
              type="button"
              aria-pressed={pick === c.key}
              onClick={() => setPick(pick === c.key ? "" : c.key)}
              className={`inline-flex min-h-9 items-center rounded-full border px-3 text-sm whitespace-nowrap ${
                pick === c.key
                  ? "border-primary bg-primary text-primary-foreground"
                  : "border-border bg-card text-muted-foreground hover:border-accent"
              }`}
            >
              {c.label} {c.n}
            </button>
          ))}
        </div>
      </div>

      {shown.length > 0 ? (
        list(shown)
      ) : (
        <p className="rounded-md border border-border bg-card p-6 text-sm text-muted-foreground">
          {rows.length === 0 ? "還沒有員工資料。" : "在職的員工裡沒有符合的人。"}
        </p>
      )}

      {left.length > 0 && (
        <section className="mt-8">
          <button
            type="button"
            aria-expanded={showLeft}
            disabled={q !== ""}
            onClick={() => setLeftOpen((v) => !v)}
            className="mb-3 inline-flex min-h-11 items-center gap-1.5 text-base font-semibold text-primary"
          >
            {showLeft ? (
              <ChevronDown className="size-4 text-muted-foreground" />
            ) : (
              <ChevronRight className="size-4 text-muted-foreground" />
            )}
            已離職
            <span className="text-sm font-normal text-muted-foreground">{left.length} 人</span>
          </button>
          {showLeft && list(left)}
        </section>
      )}

      {dialog?.kind === "new" && (
        <EmployeeModal row={null} freeAccounts={freeAccounts} onClose={() => setDialog(null)} />
      )}
      {dialog?.kind === "edit" && (
        <EmployeeModal key={dialog.row.id} row={dialog.row} freeAccounts={freeAccounts} onClose={() => setDialog(null)} />
      )}
      {dialog?.kind === "pay" && (
        <PayModal
          person={{ id: dialog.row.id, full_name: dialog.row.name }}
          history={dialog.row.payHistory}
          onClose={() => setDialog(null)}
        />
      )}
    </div>
  );
}

function AccountCell({ row }: { row: EmployeeRow }) {
  if (row.account) {
    return (
      <>
        <span className="font-mono">{row.account.username || "—"}</span>
        {!row.account.isActive && <span className="ml-1.5 text-xs text-muted-foreground">已停用</span>}
      </>
    );
  }
  if (!row.isActive) return <span className="text-muted-foreground">沒有</span>;
  return (
    <span className="text-muted-foreground">
      沒有
      <Link href={`/accounts?new=${row.id}`} className="ml-2 text-primary underline-offset-4 hover:text-accent hover:underline">
        開帳號
      </Link>
    </span>
  );
}

function People({
  people,
  payrollAccess,
  onEdit,
  onPay,
}: {
  people: EmployeeRow[];
  payrollAccess: boolean;
  onEdit: (r: EmployeeRow) => void;
  onPay: (r: EmployeeRow) => void;
}) {
  const buttons = (r: EmployeeRow) => (
    <>
      <button type="button" onClick={() => onEdit(r)} className={BTN} aria-label={`編輯${r.name}`}>
        編輯
      </button>
      {payrollAccess && (
        <button type="button" onClick={() => onPay(r)} className={BTN} aria-label={`設定${r.name}的薪制`}>
          薪制
        </button>
      )}
    </>
  );
  const anyLeft = people.some((r) => !r.isActive);
  return (
    <>
      <div className="hidden overflow-x-auto rounded-md border border-border bg-card md:block">
        <table className="w-full whitespace-nowrap text-sm">
          <thead className="bg-surface text-left text-muted-foreground">
            <tr>
              <th className="px-4 py-2.5 font-medium">姓名</th>
              <th className="px-4 py-2.5 font-medium">職務</th>
              <th className="px-4 py-2.5 font-medium">公司</th>
              <th className="px-4 py-2.5 font-medium">電話</th>
              <th className="px-4 py-2.5 font-medium">到職</th>
              {anyLeft && <th className="px-4 py-2.5 font-medium">離職</th>}
              {payrollAccess && <th className="px-4 py-2.5 font-medium">薪制</th>}
              <th className="px-4 py-2.5 font-medium">登入帳號</th>
              <th className="px-4 py-2.5">
                <span className="sr-only">操作</span>
              </th>
            </tr>
          </thead>
          <tbody className="divide-y divide-divider">
            {people.map((r) => (
              <tr key={r.id} className="hover:bg-surface-hover">
                <td className="px-4 py-2.5 font-medium text-primary">{r.name}</td>
                <td className="px-4 py-2.5">{JOB_LABEL[r.role] ?? r.role}</td>
                <td className="px-4 py-2.5">{getCompanyShort(r.company) || "—"}</td>
                <td className="px-4 py-2.5 tabular-nums">{r.phone ?? "—"}</td>
                <td className="px-4 py-2.5 tabular-nums">{day(r.hiredOn)}</td>
                {anyLeft && <td className="px-4 py-2.5 tabular-nums">{day(r.leftOn)}</td>}
                {payrollAccess && (
                  <td className="px-4 py-2.5">
                    <PaySummary history={r.payHistory} compact />
                  </td>
                )}
                <td className="px-4 py-2.5">
                  <AccountCell row={r} />
                </td>
                <td className="px-4 py-2">
                  <div className="flex justify-end gap-1.5">{buttons(r)}</div>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      <ul className="space-y-3 md:hidden">
        {people.map((r) => (
          <li key={r.id} className="rounded-md border border-border bg-card p-4">
            <div className="flex items-baseline justify-between gap-3">
              <span className="text-base font-semibold text-primary">{r.name}</span>
              <span className="shrink-0 text-sm text-muted-foreground">
                {[JOB_LABEL[r.role], getCompanyShort(r.company)].filter(Boolean).join("・")}
              </span>
            </div>
            <dl className="mt-2 grid grid-cols-[4.5rem_1fr] gap-y-1 text-sm">
              {r.phone && (
                <>
                  <dt className="text-muted-foreground">電話</dt>
                  <dd>{r.phone}</dd>
                </>
              )}
              {!r.isActive && (
                <>
                  <dt className="text-muted-foreground">離職</dt>
                  <dd>{day(r.leftOn)}</dd>
                </>
              )}
              {payrollAccess && (
                <>
                  <dt className="text-muted-foreground">薪制</dt>
                  <dd>
                    <PaySummary history={r.payHistory} compact />
                  </dd>
                </>
              )}
              <dt className="text-muted-foreground">登入帳號</dt>
              <dd>
                <AccountCell row={r} />
              </dd>
            </dl>
            <div className="mt-3 flex gap-2">{buttons(r)}</div>
          </li>
        ))}
      </ul>
    </>
  );
}
