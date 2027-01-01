"use client";

import Link from "next/link";
import { useState } from "react";
import { ChevronDown, ChevronRight, Plus, Search } from "lucide-react";
import { PayModal, PaySummary, todayTaipei } from "@/components/payroll/pay-modal";
import { Button } from "@/components/ui/button";
import { getCompanyShort } from "@/lib/companies";
import type { GradeChange } from "@/lib/payroll/grades";
import { payProfileOn, type PayProfile } from "@/lib/payroll/pay-profiles";
import {
  DUTY_LABEL,
  JOB_LABEL,
  JOB_ROLES,
  SUPERVISOR_ISSUE_LABEL,
  supervisorIssue,
  type Duty,
} from "@/lib/staff/employees";
import type { Rank } from "@/lib/requests/allowance";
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
  account: { username: string; isActive: boolean; role: UserRole } | null;
  /** 看不到薪資金額的人一律空的 */
  payHistory: PayProfile[];
  /** 調整職等的紀錄;看不到薪資總表的人是空的 */
  grades: GradeChange[];
  /** 協理、會計(只是登記,不給權限) */
  duties: Duty[];
  /** 直屬主管的員工 id */
  supervisorId: string | null;
  /** 有沒有季績效獎金(只有日薪人員會算) */
  perfBonus: boolean;
  /** 單位、職稱 */
  unit: string | null;
  title: string | null;
  /** 身分(津貼用) */
  rank: Rank;
  /** 近一年出勤天數,人工填的;null = 看出勤登記 */
  yearDays: number | null;
  /** 系統上線前,from 那個特休年度已經休掉幾天 */
  annualBefore: { days: number; from: string } | null;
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
/** 直屬主管:名字,以及要不要請人處理(warn 有字 = 要) */
type Boss = { name: string | null; warn: string | null };

const BTN =
  "inline-flex min-h-11 items-center whitespace-nowrap rounded-md border border-border bg-card px-3 text-sm hover:border-accent hover:text-accent md:min-h-8 md:px-2.5";

export function EmployeeList({
  rows,
  freeAccounts,
  payrollAccess,
  orgReady,
  placeReady,
  rankReady,
  annualReady,
  canSeePerms,
  canLeave,
  initialPick = "",
  loadError,
}: {
  rows: EmployeeRow[];
  freeAccounts: AccountOption[];
  payrollAccess: boolean;
  /** 直屬主管、協理、會計的欄位建好了沒(migration-2.57) */
  orgReady: boolean;
  placeReady: boolean;
  rankReady: boolean;
  annualReady: boolean;
  /** 打得開「某個人的權限」那一頁 */
  canSeePerms: boolean;
  /** 可以把人標成離職、停用帳號(會計以上) */
  canLeave: boolean;
  /** 一進來就選好的篩選,薪資頁連過來時用(no-pay) */
  initialPick?: string;
  loadError: string | null;
}) {
  const [dialog, setDialog] = useState<Dialog>(null);
  const [q, setQ] = useState("");
  const [pick, setPick] = useState(initialPick);
  const [leftOpen, setLeftOpen] = useState(false);

  const active = rows.filter((r) => r.isActive);
  const byId = new Map(rows.map((r) => [r.id, r]));
  const today = todayTaipei();
  const bossOf = (r: EmployeeRow): Boss => {
    if (!orgReady) return { name: null, warn: null };
    if (r.supervisorId) {
      const boss = byId.get(r.supervisorId);
      const issue = supervisorIssue(boss);
      return { name: boss?.name ?? null, warn: issue && r.isActive ? `${SUPERVISOR_ISSUE_LABEL[issue]}，要改選` : null };
    }
    // 薪制只有看得到薪資的人拿得到,其他人不會看到這個提醒
    const monthly = payProfileOn(r.payHistory, today)?.employment_type === "monthly";
    return { name: null, warn: r.isActive && monthly && r.role !== "owner" ? "還沒設直屬主管" : null };
  };
  const words = q.toLowerCase().split(/\s+/).filter(Boolean);
  const found = (r: EmployeeRow) =>
    words.every((w) =>
      `${r.name} ${r.phone ?? ""} ${r.company ?? ""} ${r.unit ?? ""} ${r.title ?? ""} ${r.account?.username ?? ""}`.toLowerCase().includes(w),
    );
  const inPick = (r: EmployeeRow) => {
    if (pick === "") return true;
    if (pick === "no-account") return !r.account;
    if (pick === "no-pay") return r.payHistory.length === 0;
    if (pick === "boss") return bossOf(r).warn !== null;
    return r.role === pick;
  };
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
    ...(payrollAccess
      ? [{ key: "no-pay", label: "沒設薪制", n: active.filter((r) => r.payHistory.length === 0).length }]
      : []),
    { key: "boss", label: "主管待設定", n: active.filter((r) => bossOf(r).warn !== null).length },
    // 選著的那顆留著:最後一位設完薪制變 0 人時,才看得到現在在篩什麼、也按得掉
  ].filter((c) => c.key === "" || c.key === pick || c.n > 0);

  const list = (people: EmployeeRow[]) => (
    <People
      people={people}
      payrollAccess={payrollAccess}
      bossOf={bossOf}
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
            placeholder="搜尋姓名、職稱、電話、帳號"
            aria-label="搜尋姓名、職稱、電話、帳號"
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
          {rows.length === 0 ? "還沒有員工資料。" : pick === "no-pay" && q === "" ? "在職的員工都設好薪制了。" : pick === "boss" && q === "" ? "直屬主管都設好了。" : "在職的員工裡沒有符合的人。"}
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
        <EmployeeModal row={null} people={rows} orgReady={orgReady} placeReady={placeReady} rankReady={rankReady} annualReady={annualReady} canSeePerms={canSeePerms} canLeave={canLeave} payrollAccess={payrollAccess} freeAccounts={freeAccounts} onClose={() => setDialog(null)} />
      )}
      {dialog?.kind === "edit" && (
        <EmployeeModal
          key={dialog.row.id}
          row={dialog.row}
          people={rows}
          orgReady={orgReady}
          placeReady={placeReady}
          rankReady={rankReady}
          annualReady={annualReady}
          canSeePerms={canSeePerms}
          canLeave={canLeave}
          payrollAccess={payrollAccess}
          freeAccounts={freeAccounts}
          onClose={() => setDialog(null)}
        />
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

function DutyTags({ duties }: { duties: Duty[] }) {
  return duties.map((d) => (
    <span key={d} className="ml-1.5 rounded-full bg-secondary px-2 py-0.5 text-xs text-primary">
      {DUTY_LABEL[d]}
    </span>
  ));
}

/** 職務下面那一行:直屬主管 */
function SubLine({ boss }: { boss: Boss }) {
  if (!boss.name && !boss.warn) return null;
  return (
    <div className="mt-0.5 text-xs text-muted-foreground">
      {boss.name && "主管 "}
      <BossText boss={boss} />
    </div>
  );
}

function BossText({ boss }: { boss: Boss }) {
  return (
    <>
      {boss.name}
      {boss.warn && <span className={`text-warning-strong ${boss.name ? "ml-1.5" : ""}`}>{boss.warn}</span>}
    </>
  );
}

/** 薪制和它的按鈕放在同一格 */
function PayCell({ row, onPay }: { row: EmployeeRow; onPay: (r: EmployeeRow) => void }) {
  const unset = row.payHistory.length === 0;
  return (
    <div className="flex w-52 max-w-full items-center justify-between gap-3">
      <PaySummary history={row.payHistory} compact />
      <button
        type="button"
        onClick={() => onPay(row)}
        className={BTN}
        aria-label={`${unset ? "設定" : "調整"}${row.name}的薪制`}
      >
        {unset ? "設定" : "調整"}
      </button>
    </div>
  );
}

function People({
  people,
  payrollAccess,
  bossOf,
  onEdit,
  onPay,
}: {
  people: EmployeeRow[];
  payrollAccess: boolean;
  bossOf: (r: EmployeeRow) => Boss;
  onEdit: (r: EmployeeRow) => void;
  onPay: (r: EmployeeRow) => void;
}) {
  const editButton = (r: EmployeeRow) => (
    <button type="button" onClick={() => onEdit(r)} className={BTN} aria-label={`編輯${r.name}`}>
      編輯
    </button>
  );
  const anyLeft = people.some((r) => !r.isActive);
  return (
    <>
      {/* 左邊有選單,寬度不夠放整張表:平板用卡片;小筆電的表格先收起公司、電話、到職(按編輯看得到) */}
      <div className="relative hidden overflow-x-auto rounded-md border border-border bg-card lg:block">
        <table className="w-full whitespace-nowrap text-sm">
          <thead className="bg-surface text-left text-muted-foreground">
            <tr>
              <th className="px-4 py-2.5 font-medium">姓名</th>
              <th className="px-4 py-2.5 font-medium">職務</th>
              <th className="px-4 py-2.5 font-medium max-xl:hidden">公司</th>
              <th className="px-4 py-2.5 font-medium max-xl:hidden">電話</th>
              <th className="px-4 py-2.5 font-medium max-xl:hidden">到職</th>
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
                {/* 直屬主管放在職務下面一行,不另開一欄 */}
                <td className="px-4 py-2">
                  {r.title || JOB_LABEL[r.role] || r.role}
                  <DutyTags duties={r.duties} />
                  <SubLine boss={bossOf(r)} />
                </td>
                <td className="px-4 py-2.5 max-xl:hidden">{getCompanyShort(r.company) || "—"}</td>
                <td className="px-4 py-2.5 tabular-nums max-xl:hidden">{r.phone ?? "—"}</td>
                <td className="px-4 py-2.5 tabular-nums max-xl:hidden">{day(r.hiredOn)}</td>
                {anyLeft && <td className="px-4 py-2.5 tabular-nums">{day(r.leftOn)}</td>}
                {payrollAccess && (
                  <td className="px-4 py-2">
                    <PayCell row={r} onPay={onPay} />
                  </td>
                )}
                <td className="px-4 py-2.5">
                  <AccountCell row={r} />
                </td>
                <td className="px-4 py-2 text-right">{editButton(r)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      <ul className="grid gap-3 md:grid-cols-2 lg:hidden">
        {people.map((r) => {
          const boss = bossOf(r);
          return (
          <li key={r.id} className="rounded-md border border-border bg-card p-4">
            <div className="flex items-baseline justify-between gap-3">
              <span className="shrink-0 text-base font-semibold text-primary">{r.name}</span>
              <span className="text-right text-sm text-muted-foreground">
                {[r.title || JOB_LABEL[r.role], getCompanyShort(r.company)].filter(Boolean).join("・")}
                <DutyTags duties={r.duties} />
              </span>
            </div>
            <dl className="mt-2 grid grid-cols-[4.5rem_minmax(0,1fr)] items-center gap-y-1 text-sm">
              {r.phone && (
                <>
                  <dt className="text-muted-foreground">電話</dt>
                  <dd>{r.phone}</dd>
                </>
              )}
              {(boss.name || boss.warn) && (
                <>
                  <dt className="text-muted-foreground">直屬主管</dt>
                  <dd>
                    <BossText boss={boss} />
                  </dd>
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
                    <PayCell row={r} onPay={onPay} />
                  </dd>
                </>
              )}
              <dt className="text-muted-foreground">登入帳號</dt>
              <dd>
                <AccountCell row={r} />
              </dd>
            </dl>
            <div className="mt-3">{editButton(r)}</div>
          </li>
          );
        })}
      </ul>
    </>
  );
}
