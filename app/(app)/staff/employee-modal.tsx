"use client";

import { useState, useTransition } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import { GradeHistory } from "@/components/payroll/grade-history";
import { Modal } from "@/components/payroll/modal";
import { todayTaipei } from "@/components/payroll/pay-modal";
import { Button } from "@/components/ui/button";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { COMPANIES, getCompanyShort } from "@/lib/companies";
import { annualYear } from "@/lib/leaving/annual";
import { LEAVING_UNITS } from "@/lib/leaving/types";
import { links } from "@/lib/links";
import { ROLE_LABEL } from "@/lib/monitor/labels";
import { payProfileOn } from "@/lib/payroll/pay-profiles";
import {
  DUTIES,
  DUTY_LABEL,
  JOB_LABEL,
  JOB_ROLES,
  SUPERVISOR_ISSUE_LABEL,
  isJobRole,
  makesSupervisorLoop,
  supervisorIssue,
  type Duty,
  type JobRole,
} from "@/lib/staff/employees";
import { RANKS, RANK_LABEL, type Rank } from "@/lib/requests/allowance";
import { createEmployeeAction, deleteEmployeeAction, updateEmployeeAction } from "./actions";
import type { AccountOption, EmployeeRow } from "./employee-list";

const SELECT =
  "mt-1 h-11 w-full rounded-md border border-border bg-white px-3 text-base outline-none focus-visible:border-accent focus-visible:ring-2 focus-visible:ring-accent/30 md:h-10 md:text-sm";

/** 新增 / 編輯員工。row = null 是新增。 */
export function EmployeeModal({
  row,
  people,
  orgReady,
  placeReady,
  rankReady,
  annualReady,
  canSeePerms,
  canLeave,
  payrollAccess,
  freeAccounts,
  onClose,
}: {
  row: EmployeeRow | null;
  /** 全部員工(選直屬主管用) */
  people: EmployeeRow[];
  /** 直屬主管、協理、會計的欄位建好了沒 */
  orgReady: boolean;
  /** 單位、職稱的欄位建好了沒 */
  placeReady: boolean;
  rankReady: boolean;
  annualReady: boolean;
  /** 打得開「某個人的權限」那一頁 */
  canSeePerms: boolean;
  /** 可以把人標成離職、停用帳號(會計以上) */
  canLeave: boolean;
  payrollAccess: boolean;
  freeAccounts: AccountOption[];
  onClose: () => void;
}) {
  const router = useRouter();
  const [pending, start] = useTransition();
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [name, setName] = useState(row?.name ?? "");
  const [role, setRole] = useState<JobRole | null>(row ? (isJobRole(row.role) ? row.role : null) : "field_assistant");
  const [company, setCompany] = useState(row?.company ?? "");
  const [phone, setPhone] = useState(row?.phone ?? "");
  const [hiredOn, setHiredOn] = useState(row?.hiredOn ?? "");
  const [note, setNote] = useState(row?.note ?? "");
  const [accountId, setAccountId] = useState(row?.account ? row.id : "");
  const [isActive, setIsActive] = useState(row?.isActive ?? true);
  const [leftOn, setLeftOn] = useState(row?.leftOn ?? todayTaipei());
  const [alsoAccount, setAlsoAccount] = useState(true);

  const [duties, setDuties] = useState<Duty[]>(row?.duties ?? []);
  const [supervisorId, setSupervisorId] = useState(row?.supervisorId ?? "");
  const [perfBonus, setPerfBonus] = useState(row?.perfBonus ?? true);
  const [unit, setUnit] = useState(row?.unit ?? "");
  const [title, setTitle] = useState(row?.title ?? "");
  const [rank, setRank] = useState<Rank>(row?.rank ?? "staff");
  const [yearDays, setYearDays] = useState(row?.yearDays == null ? "" : String(row.yearDays));
  // 以前那一輪填的不算了,當成空白
  const [annualUsed, setAnnualUsed] = useState(
    row?.annualBefore && row.hiredOn && row.annualBefore.from >= (annualYear(row.hiredOn, todayTaipei())?.from ?? "9999")
      ? String(row.annualBefore.days)
      : "",
  );

  // 選著的帳號是什麼角色(決定預設能用哪些功能)
  const accountRole =
    accountId === "" ? null : row?.account && accountId === row.id ? row.account.role : freeAccounts.find((a) => a.id === accountId)?.role;

  // 可以選的主管:在職、不是自己、選了不會繞成一圈
  const bosses = people.filter((p) => p.isActive && p.id !== row?.id && !(row && makesSupervisorLoop(people, row.id, p.id)));
  const currentBoss = people.find((p) => p.id === supervisorId);
  const bossIssue = supervisorId ? supervisorIssue(currentBoss) : null;
  // 季績效獎金只有日薪人員會算:知道他是月薪就不問(看不到薪制的人照樣看到這一格,不透露誰是哪一種)
  const askPerfBonus =
    !payrollAccess || payProfileOn(row?.payHistory ?? [], todayTaipei())?.employment_type !== "monthly";

  // 特休從到職日起算,一年一輪;「已經休掉幾天」只問現在這一輪
  const annualNow = /^\d{4}-\d{2}-\d{2}$/.test(hiredOn) ? annualYear(hiredOn, todayTaipei()) : null;
  const askAnnual =
    annualReady && annualNow !== null && payProfileOn(row?.payHistory ?? [], todayTaipei())?.employment_type !== "daily";

  const companies = company && !(COMPANIES as readonly string[]).includes(company) ? [company, ...COMPANIES] : COMPANIES;
  const statusChanged = row !== null && row.isActive !== isActive;
  // 帳號已經是要的狀態就不用問
  const askAccount = statusChanged && row.account !== null && accountId === row.id && row.account.isActive !== isActive;

  function pickAccount(id: string) {
    setAccountId(id);
    const a = freeAccounts.find((x) => x.id === id);
    if (!a) return;
    // 帶入還沒填的欄位
    if (!name.trim()) setName(a.name);
    if (!phone.trim()) setPhone(a.phone ?? "");
    if (!company) setCompany(a.company ?? "");
    if (!row && isJobRole(a.role)) setRole(a.role);
  }

  function save() {
    start(async () => {
      const fields = {
        fullName: name,
        role,
        company: company || null,
        phone,
        hiredOn: hiredOn || null,
        note,
        accountId: accountId || null,
        ...(orgReady
          ? { org: { duties, supervisorId: supervisorId || null, ...(askPerfBonus ? { perfBonus } : {}) } }
          : {}),
        ...(placeReady ? { place: { unit, title } } : {}),
        ...(rankReady ? { allowance: { rank, yearDays: yearDays.trim() === "" ? null : Number(yearDays) } } : {}),
        ...(askAnnual
          ? { annualBefore: Number(annualUsed) > 0 ? { days: Number(annualUsed), from: annualNow.from } : null }
          : {}),
      };
      const res = row
        ? await updateEmployeeAction({
            ...fields,
            id: row.id,
            isActive,
            leftOn: isActive ? null : leftOn || null,
            alsoAccount: askAccount && alsoAccount,
          })
        : await createEmployeeAction(fields);
      if (!res.ok) {
        toast.error(res.error);
        return;
      }
      toast.success(row ? "已儲存" : `已新增「${name.trim()}」`);
      onClose();
      router.refresh();
    });
  }

  function remove() {
    if (!row) return;
    start(async () => {
      const res = await deleteEmployeeAction(row.id);
      setConfirmDelete(false);
      if (!res.ok) {
        toast.error(res.error);
        return;
      }
      toast.success(`已刪除「${row.name}」`);
      onClose();
      router.refresh();
    });
  }

  return (
    <>
      <Modal
        wide
        title={row ? `編輯員工：${row.name}` : "新增員工"}
        onClose={onClose}
        footer={
          <>
            {row ? (
              <button
                type="button"
                onClick={() => setConfirmDelete(true)}
                disabled={pending}
                className="min-h-11 px-1 text-sm text-destructive underline-offset-4 hover:underline md:min-h-8"
              >
                刪除
              </button>
            ) : (
              <span />
            )}
            <div className="flex gap-2">
              <Button type="button" variant="outline" onClick={onClose}>
                取消
              </Button>
              <Button type="button" onClick={save} disabled={pending || name.trim() === ""}>
                {pending ? "儲存中…" : "儲存"}
              </Button>
            </div>
          </>
        }
      >
        <div className="grid gap-4 sm:grid-cols-2">
          <div>
            <Label htmlFor="emp-name">姓名</Label>
            <Input id="emp-name" className="mt-1" value={name} maxLength={60} onChange={(e) => setName(e.target.value)} />
          </div>
          <div>
            <Label htmlFor="emp-phone">電話（選填）</Label>
            <Input id="emp-phone" className="mt-1" type="tel" value={phone} maxLength={40} onChange={(e) => setPhone(e.target.value)} />
          </div>
          <div>
            <Label htmlFor="emp-role">職務</Label>
            <select id="emp-role" className={SELECT} value={role ?? ""} onChange={(e) => setRole(isJobRole(e.target.value) ? e.target.value : null)}>
              {row && !isJobRole(row.role) && <option value="">{JOB_LABEL[row.role]}</option>}
              {JOB_ROLES.map((r) => (
                <option key={r} value={r}>
                  {JOB_LABEL[r]}
                </option>
              ))}
            </select>
          </div>
          <div>
            <Label htmlFor="emp-company">公司</Label>
            <select id="emp-company" className={SELECT} value={company} onChange={(e) => setCompany(e.target.value)}>
              <option value="">未填</option>
              {companies.map((c) => (
                <option key={c} value={c}>
                  {getCompanyShort(c)}
                </option>
              ))}
            </select>
          </div>
          {placeReady && (
            <>
              <div>
                <Label htmlFor="emp-unit">單位</Label>
                <select id="emp-unit" className={SELECT} value={unit} onChange={(e) => setUnit(e.target.value)}>
                  <option value="">未填</option>
                  {unit && !(LEAVING_UNITS as readonly string[]).includes(unit) && <option value={unit}>{unit}</option>}
                  {LEAVING_UNITS.map((u) => (
                    <option key={u} value={u}>
                      {u}
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <Label htmlFor="emp-title">職稱（選填）</Label>
                <Input id="emp-title" className="mt-1" value={title} maxLength={40} placeholder="例：水電技術員" onChange={(e) => setTitle(e.target.value)} />
              </div>
            </>
          )}
          <div>
            <Label htmlFor="emp-hired">到職日（選填）</Label>
            <Input id="emp-hired" className="mt-1" type="date" value={hiredOn} onChange={(e) => setHiredOn(e.target.value)} />
          </div>
          <div>
            <Label htmlFor="emp-account">登入帳號</Label>
            <select id="emp-account" className={SELECT} value={accountId} onChange={(e) => pickAccount(e.target.value)}>
              {row?.account && <option value={row.id}>{row.account.username}</option>}
              <option value="">{row?.account ? "解除連結" : "沒有"}</option>
              {freeAccounts.length > 0 && (
                <optgroup label="還沒連到員工的帳號">
                  {freeAccounts.map((a) => (
                    <option key={a.id} value={a.id}>
                      {a.name}（{a.hint}）
                    </option>
                  ))}
                </optgroup>
              )}
            </select>
          </div>
          {row?.account && accountId !== row.id && (
            <p className="text-sm text-warning-strong sm:col-span-2">
              出勤與薪資會留在這位員工這邊，原本的帳號之後看不到這些資料。
            </p>
          )}
          {orgReady && (
            <>
              <div>
                <Label htmlFor="emp-boss">直屬主管</Label>
                <select id="emp-boss" className={SELECT} value={supervisorId} onChange={(e) => setSupervisorId(e.target.value)}>
                  <option value="">沒有設定</option>
                  {supervisorId && !bosses.some((p) => p.id === supervisorId) && (
                    <option value={supervisorId}>{currentBoss?.name ?? "找不到這個人"}</option>
                  )}
                  {bosses.map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.name}（{[...p.duties.map((d) => DUTY_LABEL[d]), JOB_LABEL[p.role]].join("、")}）
                    </option>
                  ))}
                </select>
                {bossIssue && (
                  <p className="mt-1 text-sm text-warning-strong">{SUPERVISOR_ISSUE_LABEL[bossIssue]}，請改選</p>
                )}
              </div>
              <fieldset>
                <legend className="text-sm font-medium">另外擔任</legend>
                <div className="mt-1 flex flex-wrap gap-x-5">
                  {DUTIES.map((d) => (
                    <label key={d} className="flex min-h-11 items-center gap-2.5 text-sm md:min-h-10">
                      <input
                        type="checkbox"
                        className="size-5 accent-primary"
                        checked={duties.includes(d)}
                        onChange={(e) => setDuties(e.target.checked ? [...duties, d] : duties.filter((x) => x !== d))}
                      />
                      {DUTY_LABEL[d]}
                    </label>
                  ))}
                </div>
              </fieldset>
              <p className="-mt-2 text-sm text-muted-foreground sm:col-span-2">
                請假、加班單、預支、津貼和離職單會照這裡的人送簽。工地主任就算登記成會計或協理，也不會收到預支和津貼。
              </p>
              {askPerfBonus && (
                <label className="flex min-h-11 items-center gap-2.5 text-sm sm:col-span-2 md:min-h-8">
                  <input
                    type="checkbox"
                    className="size-5 accent-primary"
                    checked={perfBonus}
                    onChange={(e) => setPerfBonus(e.target.checked)}
                  />
                  <span>
                    有季績效獎金<span className="ml-1.5 text-muted-foreground">只有日薪人員會算</span>
                  </span>
                </label>
              )}
            </>
          )}
          {rankReady && (
            <>
              <div>
                <Label htmlFor="emp-rank">身分（津貼用）</Label>
                <select id="emp-rank" className={SELECT} value={rank} onChange={(e) => setRank(e.target.value as Rank)}>
                  {RANKS.map((r) => (
                    <option key={r} value={r}>
                      {RANK_LABEL[r]}
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <Label htmlFor="emp-year-days">近一年出勤天數</Label>
                <Input
                  id="emp-year-days"
                  className="mt-1"
                  type="number"
                  inputMode="decimal"
                  min={0}
                  max={366}
                  step={0.5}
                  value={yearDays}
                  placeholder="空白＝看出勤登記"
                  onChange={(e) => setYearDays(e.target.value)}
                />
              </div>
            </>
          )}
          {askAnnual && (
            <div>
              <Label htmlFor="emp-annual-used">系統上線前已休特休（天）</Label>
              <Input
                id="emp-annual-used"
                className="mt-1"
                type="number"
                inputMode="decimal"
                min={0}
                max={60}
                step={0.5}
                value={annualUsed}
                placeholder="沒有就空白"
                onChange={(e) => setAnnualUsed(e.target.value)}
              />
              <p className="mt-1 text-sm tabular-nums text-muted-foreground">
                {annualNow!.from.replaceAll("-", "/")} 到 {annualNow!.to.replaceAll("-", "/")} 有 {annualNow!.days} 天
              </p>
            </div>
          )}
          <div className="border-t border-divider pt-4 sm:col-span-2">
            <span className="text-sm font-medium">能用哪些功能</span>
            <p className="mt-1 flex flex-wrap items-center gap-x-2 text-sm">
              {accountRole ? (ROLE_LABEL[accountRole] ?? accountRole) : "還沒有登入帳號"}
              {/* 開新分頁:這裡填到一半的不會不見 */}
              <Link
                href={accountRole && canSeePerms ? links.adminPerson(accountId) : "/accounts"}
                target="_blank"
                className="inline-flex min-h-11 items-center text-primary underline-offset-4 hover:text-accent hover:underline md:min-h-0"
              >
                {!accountRole ? "到帳號管理開帳號" : canSeePerms ? "看他的權限" : "到帳號管理"}
              </Link>
            </p>
          </div>
          <div className="sm:col-span-2">
            <Label htmlFor="emp-note">備註（選填）</Label>
            <Input id="emp-note" className="mt-1" value={note} maxLength={500} onChange={(e) => setNote(e.target.value)} />
          </div>

          {row && row.grades.length > 0 && (
            <div className="border-t border-divider pt-4 sm:col-span-2">
              <p className="mb-1.5 text-sm font-medium">職等紀錄</p>
              <GradeHistory changes={row.grades} />
            </div>
          )}

          {row && canLeave && (
            <div className="border-t border-divider pt-4 sm:col-span-2">
              <span className="text-sm font-medium">在職狀況</span>
              <div className="mt-2 flex flex-wrap items-center gap-2">
                {[true, false].map((v) => (
                  <button
                    key={String(v)}
                    type="button"
                    aria-pressed={isActive === v}
                    onClick={() => setIsActive(v)}
                    className={`min-h-11 rounded-md border px-4 text-sm md:min-h-10 ${
                      isActive === v
                        ? "border-primary bg-primary text-primary-foreground"
                        : "border-border bg-card text-foreground hover:border-accent"
                    }`}
                  >
                    {v ? "在職" : "離職"}
                  </button>
                ))}
                {!isActive && (
                  <label className="flex items-center gap-2 text-sm">
                    離職日
                    <Input type="date" className="w-40" value={leftOn} onChange={(e) => setLeftOn(e.target.value)} />
                  </label>
                )}
              </div>
              {statusChanged && !isActive && (
                <p className="mt-2 text-sm text-muted-foreground">
                  這裡只改狀態。要一起結清預支、特休、補休，請從
                  <Link href="/leaving/new" className="mx-1 text-accent underline underline-offset-4">
                    離職
                  </Link>
                  辦。
                </p>
              )}
              {askAccount && (
                <label className="mt-3 flex min-h-11 items-center gap-2.5 text-sm">
                  <input
                    type="checkbox"
                    className="size-5 accent-primary"
                    checked={alsoAccount}
                    onChange={(e) => setAlsoAccount(e.target.checked)}
                  />
                  {isActive ? "同時重新啟用他的登入帳號" : "同時停用他的登入帳號"}
                </label>
              )}
            </div>
          )}
        </div>
      </Modal>
      <ConfirmDialog
        open={confirmDelete}
        title={`刪除「${row?.name ?? ""}」的員工資料`}
        description="只有建錯的才刪；有出勤、排班或薪資資料的刪不掉。登入帳號不受影響。"
        confirmText="刪除"
        danger
        pending={pending}
        onConfirm={remove}
        onCancel={() => setConfirmDelete(false)}
      />
    </>
  );
}
