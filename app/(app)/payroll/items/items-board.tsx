"use client";

import { useMemo, useState, useTransition } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import { ChevronLeft, ChevronRight, Minus, Plus, Repeat, SlidersHorizontal } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { PAY_GROUPS, PAY_GROUP_LABEL, payGroupOf } from "@/lib/payroll/attendance-days";
import {
  INSURANCE_MODE_LABEL,
  describeInsurance,
  insuranceBreakdown,
  normalizeGrades,
  type EmployeeInsurance,
  type InsuranceMode,
} from "@/lib/payroll/insurance";
import {
  PAY_ITEM_KINDS,
  PAY_ITEM_KIND_LABEL,
  buildPayLines,
  formatSigned,
  payLineTotals,
  shiftMonth,
  sortPayItems,
  type MonthPayItem,
  type PayItem,
  type PayItemKind,
  type PayLine,
  type PayLineScope,
  type RecurringPayItem,
} from "@/lib/payroll/pay-items";
import { formatNTD, type EmploymentType } from "@/lib/payroll/pay-profiles";
import type { InsuranceRules } from "@/lib/payroll/settings";
import { Modal } from "@/components/payroll/modal";
import { deletePayLineAction, saveInsuranceAction, savePayItemAction, savePayLineAction } from "./actions";
import { links } from "@/lib/links";
import { InsuredCompany } from "./insured-company";

export type ItemsPerson = {
  id: string;
  name: string;
  pay: { type: EmploymentType; amount: number } | null;
  /** 勞健保保在哪一家(這個月月底)、換過的紀錄 */
  insured: { now: string | null; history: { from: string; company: string }[] };
};

const RED = "text-destructive";

type DialogState =
  | { type: "line"; person: ItemsPerson; line?: PayLine }
  | { type: "insurance"; person: ItemsPerson }
  | { type: "catalog" }
  | null;

export function ItemsBoard({
  month,
  thisMonth,
  people,
  items,
  recurring,
  monthItems,
  insurance,
  rules,
  readOnly = false,
  monthLocked = false,
  late,
}: {
  month: string;
  /** 今天所在的月份 YYYY-MM */
  thisMonth: string;
  people: ItemsPerson[];
  items: PayItem[];
  recurring: RecurringPayItem[];
  monthItems: MonthPayItem[];
  insurance: EmployeeInsurance[];
  rules: InsuranceRules;
  readOnly?: boolean;
  /** 這個月已經結算鎖定:當月單筆不能再動,只能改每月固定與勞健保(影響之後的月份) */
  monthLocked?: boolean;
  /** 這個月遲到的月薪人員 */
  late?: React.ReactNode;
}) {
  const router = useRouter();
  const [dialog, setDialog] = useState<DialogState>(null);
  const [y, mo] = month.split("-").map(Number);

  const insuranceByUser = useMemo(() => new Map(insurance.map((i) => [i.user_id, i])), [insurance]);

  /** 每個人:明細、加減合計、勞健保 */
  const cards = useMemo(
    () =>
      people.map((person) => {
        const lines = buildPayLines(person.id, items, recurring, monthItems);
        const totals = payLineTotals(lines);
        const ins = insuranceByUser.get(person.id) ?? null;
        const breakdown = insuranceBreakdown(ins, rules);
        return { person, lines, totals, ins, breakdown };
      }),
    [people, items, recurring, monthItems, insuranceByUser, rules],
  );

  const sum = cards.reduce(
    (acc, c) => ({
      add: acc.add + c.totals.add,
      deduct: acc.deduct + c.totals.deduct,
      insurance: acc.insurance + c.breakdown.total,
      unset: acc.unset + (c.breakdown.source === "unset" ? 1 : 0),
    }),
    { add: 0, deduct: 0, insurance: 0, unset: 0 },
  );

  function goMonth(delta: number) {
    router.push(links.payrollItems(shiftMonth(month, delta)));
  }

  return (
    <div>
      {/* 標題列 */}
      <div className="mb-6 flex flex-wrap items-end justify-between gap-4">
        <div>
          <h1 className="text-2xl font-semibold tracking-wide text-primary md:text-3xl">加減項與勞健保</h1>
          <p className="mt-1.5 text-sm text-muted-foreground">每個人這個月除了本薪以外，要加什麼、扣什麼。月結會照這裡帶入。</p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <div className="inline-flex h-10 items-center rounded-md border border-border bg-white">
            <button type="button" onClick={() => goMonth(-1)} className="flex h-full w-9 items-center justify-center text-muted-foreground hover:text-accent" aria-label="上個月">
              <ChevronLeft className="size-4" />
            </button>
            <span className="min-w-[6.5rem] px-1 text-center text-sm font-medium text-primary">
              {y} 年 {mo} 月
            </span>
            <button
              type="button"
              onClick={() => goMonth(1)}
              disabled={month > thisMonth}
              className="flex h-full w-9 items-center justify-center text-muted-foreground hover:text-accent disabled:opacity-30"
              aria-label="下個月"
            >
              <ChevronRight className="size-4" />
            </button>
          </div>
          <button
            type="button"
            onClick={() => setDialog({ type: "catalog" })}
            className="inline-flex h-10 items-center gap-1.5 rounded-md border border-border bg-white px-3 text-sm text-foreground transition-colors hover:border-accent hover:text-accent"
          >
            <SlidersHorizontal className="size-4" /> 項目設定
          </button>
        </div>
      </div>

      {/* 這個月的合計 */}
      <div className="mb-6 flex flex-wrap items-center gap-x-8 gap-y-3 rounded-md border border-border bg-card px-5 py-4">
        <Stat label="加項" value={formatSigned(sum.add)} />
        <Stat label="扣項" value={formatSigned(-sum.deduct)} tone={sum.deduct > 0 ? "red" : undefined} />
        <Stat label="勞健保" value={formatSigned(-sum.insurance)} tone={sum.insurance > 0 ? "red" : undefined} />
        <span className="ml-auto flex flex-wrap items-center gap-3 text-xs text-muted-foreground">
          {sum.unset > 0 && (
            <span className="rounded-full border border-warning-line bg-warning-soft px-2.5 py-0.5 text-warning-strong">
              {sum.unset} 人還沒設定勞健保
            </span>
          )}
          <span className="inline-flex items-center gap-1.5">
            <RecurringTag /> 每個月都會帶，其餘只算在 {mo} 月
          </span>
        </span>
      </div>

      {late}

      {people.length === 0 ? (
        <div className="rounded-md border border-dashed border-border bg-card px-6 py-12 text-center text-sm text-muted-foreground">
          名單是空的。到「出勤登記」按右上角「調整名單」，把要算薪水的人勾起來。
        </div>
      ) : (
        <div className="space-y-8">
          {PAY_GROUPS.map((g) => {
            const list = cards.filter((c) => payGroupOf(c.person.pay?.type) === g);
            if (list.length === 0) return null;
            return (
              <section key={g}>
                <div className="mb-3 flex items-baseline gap-2">
                  <h2 className="text-sm font-semibold tracking-wider text-primary">{PAY_GROUP_LABEL[g]}</h2>
                  <span className="text-xs text-muted-foreground">{list.length} 人</span>
                </div>
                <div className="grid grid-cols-1 items-start gap-4 lg:grid-cols-2">
                  {list.map((c) => (
                    <PersonCard
                      key={c.person.id}
                      person={c.person}
                      lines={c.lines}
                      net={c.totals.net - c.breakdown.total}
                      insuranceText={describeInsurance(c.ins)}
                      insuranceTotal={c.breakdown.total}
                      insuranceUnset={c.breakdown.source === "unset"}
                      readOnly={readOnly}
                      monthLocked={monthLocked}
                      onAdd={() => setDialog({ type: "line", person: c.person })}
                      onEditLine={(line) => setDialog({ type: "line", person: c.person, line })}
                      onInsurance={() => setDialog({ type: "insurance", person: c.person })}
                    />
                  ))}
                </div>
              </section>
            );
          })}
        </div>
      )}

      {dialog?.type === "line" && (
        <LineDialog
          person={dialog.person}
          line={dialog.line}
          month={month}
          monthLocked={monthLocked}
          items={items}
          recurringItemIds={recurring.filter((r) => r.user_id === dialog.person.id).map((r) => r.item_id)}
          onOpenCatalog={() => setDialog({ type: "catalog" })}
          onClose={() => setDialog(null)}
        />
      )}
      {dialog?.type === "insurance" && (
        <InsuranceDialog
          person={people.find((p) => p.id === dialog.person.id) ?? dialog.person}
          current={insuranceByUser.get(dialog.person.id) ?? null}
          rules={rules}
          thisMonth={thisMonth}
          onClose={() => setDialog(null)}
        />
      )}
      {dialog?.type === "catalog" && <CatalogDialog items={items} readOnly={readOnly} onClose={() => setDialog(null)} />}
    </div>
  );
}

/* ------------------------------------------------------------------ */
/* 小元件                                                               */
/* ------------------------------------------------------------------ */

function Stat({ label, value, tone }: { label: string; value: string; tone?: "red" }) {
  return (
    <span className="inline-flex items-baseline gap-2">
      <span className="text-xs text-muted-foreground">{label}</span>
      <span className={`text-xl font-semibold tabular-nums ${tone === "red" ? RED : "text-primary"}`}>{value}</span>
    </span>
  );
}

function RecurringTag() {
  return (
    <span className="inline-flex items-center gap-1 rounded-full border border-copper-line bg-surface px-1.5 py-px text-[11px] font-medium text-accent">
      <Repeat className="size-3" strokeWidth={2} />
      每月
    </span>
  );
}

function payText(pay: ItemsPerson["pay"]): string {
  if (!pay) return "還沒設定薪制";
  return `${pay.type === "daily" ? "日薪" : "月薪"} ${formatNTD(pay.amount)}`;
}

/* ------------------------------------------------------------------ */
/* 一個人一張卡                                                         */
/* ------------------------------------------------------------------ */

function PersonCard({
  person,
  lines,
  net,
  insuranceText,
  insuranceTotal,
  insuranceUnset,
  readOnly,
  monthLocked,
  onAdd,
  onEditLine,
  onInsurance,
}: {
  person: ItemsPerson;
  lines: PayLine[];
  /** 加項 − 扣項 − 勞健保 */
  net: number;
  insuranceText: string;
  insuranceTotal: number;
  insuranceUnset: boolean;
  readOnly: boolean;
  monthLocked: boolean;
  onAdd: () => void;
  onEditLine: (line: PayLine) => void;
  onInsurance: () => void;
}) {
  const rowCls =
    "flex w-full items-center gap-3 px-5 py-2.5 text-left transition-colors enabled:hover:bg-surface disabled:cursor-default";
  return (
    <article className="overflow-hidden rounded-md border border-border bg-card">
      <header className="flex items-end justify-between gap-4 px-5 pb-3.5 pt-4">
        <div className="min-w-0">
          <h3 className="truncate text-base font-semibold text-primary">{person.name}</h3>
          <p className={`mt-0.5 text-xs ${person.pay ? "text-muted-foreground" : "text-warning-strong"}`}>{payText(person.pay)}</p>
        </div>
        <div className="shrink-0 text-right">
          <div className="text-[11px] tracking-wider text-muted-foreground">本薪以外</div>
          <div className={`text-2xl font-semibold leading-tight tabular-nums ${net < 0 ? RED : "text-primary"}`}>
            {formatSigned(net)}
          </div>
        </div>
      </header>

      <ul className="divide-y divide-divider border-t border-divider">
        {lines.map((l) => (
          <li key={l.key}>
            {/* 申請單帶進來的:金額從那張單改 */}
            {l.request_id ? (
              <Link href={links.request(l.request_id)} className={`${rowCls} hover:bg-surface`}>
                <span className="flex min-w-0 flex-1 flex-wrap items-center gap-x-2 gap-y-0.5">
                  <span className="text-sm text-foreground">{l.name}</span>
                  {l.note && <span className="truncate text-xs text-muted-foreground">{l.note}</span>}
                  <span className="text-xs text-accent">看申請單</span>
                </span>
                <span className={`shrink-0 text-sm font-medium tabular-nums ${l.kind === "deduct" ? RED : "text-foreground"}`}>
                  {formatSigned(l.kind === "deduct" ? -l.amount : l.amount)}
                </span>
              </Link>
            ) : (
            <button
              type="button"
              className={rowCls}
              disabled={readOnly || (monthLocked && l.scope === "month")}
              onClick={() => onEditLine(l)}
              title={monthLocked && l.scope === "month" ? "這個月已結算鎖定" : "點一下修改"}
            >
              <span className="flex min-w-0 flex-1 flex-wrap items-center gap-x-2 gap-y-0.5">
                <span className="text-sm text-foreground">{l.name}</span>
                {l.scope === "recurring" && <RecurringTag />}
                {l.note && <span className="truncate text-xs text-muted-foreground">{l.note}</span>}
              </span>
              <span className={`shrink-0 text-sm font-medium tabular-nums ${l.kind === "deduct" ? RED : "text-foreground"}`}>
                {formatSigned(l.kind === "deduct" ? -l.amount : l.amount)}
              </span>
            </button>
            )}
          </li>
        ))}
        <li>
          <button type="button" className={rowCls} disabled={readOnly} onClick={onInsurance} title="點一下設定">
            <span className="flex min-w-0 flex-1 flex-wrap items-center gap-x-2 gap-y-0.5">
              <span className="text-sm text-foreground">勞健保</span>
              {insuranceUnset ? (
                <span className="rounded-full border border-warning-line bg-warning-soft px-2 py-px text-[11px] text-warning-strong">還沒設定</span>
              ) : (
                <span className="truncate text-xs text-muted-foreground">{insuranceText}</span>
              )}
            </span>
            <span className={`shrink-0 text-sm font-medium tabular-nums ${insuranceTotal > 0 ? RED : "text-faint"}`}>
              {insuranceUnset ? "—" : formatSigned(-insuranceTotal)}
            </span>
          </button>
        </li>
      </ul>

      {!readOnly && (
        <footer className="border-t border-divider px-3 py-1.5">
          <button
            type="button"
            onClick={onAdd}
            className="inline-flex h-9 items-center gap-1.5 rounded-md px-2 text-sm font-medium text-primary transition-colors hover:text-accent"
          >
            <Plus className="size-4" /> 加一筆
          </button>
        </footer>
      )}
    </article>
  );
}

/* ------------------------------------------------------------------ */
/* 對話框外殼                                                           */
/* ------------------------------------------------------------------ */

/** 兩三個選項的分段按鈕 */
function Segmented<T extends string>({
  value,
  options,
  onChange,
}: {
  value: T;
  options: { value: T; label: string }[];
  onChange: (v: T) => void;
}) {
  return (
    <div className="inline-flex w-full overflow-hidden rounded-md border border-border bg-white text-sm">
      {options.map((o) => (
        <button
          key={o.value}
          type="button"
          aria-pressed={value === o.value}
          onClick={() => onChange(o.value)}
          className={`h-10 flex-1 px-2 font-medium transition-colors ${
            value === o.value ? "bg-primary text-primary-foreground" : "text-foreground hover:bg-background"
          }`}
        >
          {o.label}
        </button>
      ))}
    </div>
  );
}

function parseAmount(text: string): number | null {
  const n = Number(text.replace(/[,\s]/g, ""));
  return text.trim() !== "" && Number.isInteger(n) && n > 0 ? n : null;
}

/* ------------------------------------------------------------------ */
/* 加一筆 / 修改一筆                                                    */
/* ------------------------------------------------------------------ */

function LineDialog({
  person,
  line,
  month,
  monthLocked,
  items,
  recurringItemIds,
  onOpenCatalog,
  onClose,
}: {
  person: ItemsPerson;
  line?: PayLine;
  month: string;
  monthLocked: boolean;
  items: PayItem[];
  /** 這個人已經有的每月固定項目(再加一次 = 改金額,先提醒) */
  recurringItemIds: string[];
  onOpenCatalog: () => void;
  onClose: () => void;
}) {
  const router = useRouter();
  const [isPending, startTransition] = useTransition();
  const [scope, setScope] = useState<PayLineScope>(line?.scope ?? (monthLocked ? "recurring" : "month"));
  const [itemId, setItemId] = useState<string | null>(line?.item_id ?? null);
  const [amountText, setAmountText] = useState(line ? String(line.amount) : "");
  const [note, setNote] = useState(line?.note ?? "");
  const [confirmDelete, setConfirmDelete] = useState(false);
  const mo = Number(month.split("-")[1]);

  // 停用的項目不給選,但正在改的那一筆如果用的是停用項目要留著
  const choices = sortPayItems(items.filter((i) => i.is_active || i.id === line?.item_id));
  const amount = parseAmount(amountText);
  const willOverwrite = !line && scope === "recurring" && itemId !== null && recurringItemIds.includes(itemId);

  function save() {
    if (!itemId) return toast.error("請選一個項目");
    if (amount === null) return toast.error("請填金額（大於 0 的整數）");
    startTransition(async () => {
      const res = await savePayLineAction({ id: line?.id, scope, userId: person.id, itemId, amount, note, month });
      if (res.ok) {
        toast.success(line ? "已更新" : "已加入");
        onClose();
        router.refresh();
      } else toast.error(res.error);
    });
  }

  function remove() {
    if (!line) return;
    startTransition(async () => {
      const res = await deletePayLineAction({ id: line.id, scope: line.scope });
      if (res.ok) {
        toast.success("已刪除");
        onClose();
        router.refresh();
      } else toast.error(res.error);
    });
  }

  return (
    <Modal
      title={line ? `${person.name}・修改` : `${person.name}・加一筆`}
      subtitle={line ? (line.scope === "recurring" ? "每個月固定的項目" : `只算在 ${mo} 月`) : undefined}
      onClose={onClose}
      footer={
        <>
          {line ? (
            confirmDelete ? (
              <Button type="button" variant="outline" onClick={remove} disabled={isPending} className="border-danger-line text-destructive hover:bg-danger-soft">
                確定刪除
              </Button>
            ) : (
              <button type="button" onClick={() => setConfirmDelete(true)} className="text-sm text-muted-foreground underline-offset-4 hover:text-destructive hover:underline">
                刪除這一筆
              </button>
            )
          ) : (
            <span />
          )}
          <div className="flex gap-2">
            <Button type="button" variant="outline" onClick={onClose} className="border-border">取消</Button>
            <Button type="button" onClick={save} disabled={isPending}>{isPending ? "儲存中…" : "儲存"}</Button>
          </div>
        </>
      }
    >
      <div className="space-y-5">
        {!line && monthLocked && (
          <p className="rounded-md border border-border border-l-4 border-l-warning bg-card px-3 py-2 text-sm text-foreground">
            {mo} 月已經結算鎖定，這裡只能加「每個月固定」的項目，從還沒結算的月份開始算。
          </p>
        )}
        {!line && !monthLocked && (
          <div>
            <Label className="mb-1.5 block">多久一次</Label>
            <Segmented
              value={scope}
              onChange={setScope}
              options={[
                { value: "month", label: `只有 ${mo} 月` },
                { value: "recurring", label: "每個月固定" },
              ]}
            />
          </div>
        )}

        <div>
          <Label className="mb-1.5 block">項目</Label>
          <div className="space-y-3">
            {PAY_ITEM_KINDS.map((kind) => {
              const list = choices.filter((i) => i.kind === kind);
              if (list.length === 0) return null;
              return (
                <div key={kind}>
                  <div className={`mb-1.5 text-xs font-medium tracking-wider ${kind === "deduct" ? RED : "text-success"}`}>
                    {PAY_ITEM_KIND_LABEL[kind]}
                  </div>
                  <div className="flex flex-wrap gap-1.5">
                    {list.map((i) => (
                      <button
                        key={i.id}
                        type="button"
                        aria-pressed={itemId === i.id}
                        onClick={() => setItemId(i.id)}
                        className={`h-9 rounded-md border px-3 text-sm transition-colors ${
                          itemId === i.id
                            ? "border-primary bg-primary text-primary-foreground"
                            : "border-border bg-white text-foreground hover:border-accent hover:text-accent"
                        }`}
                      >
                        {i.name}
                      </button>
                    ))}
                  </div>
                </div>
              );
            })}
            {choices.length === 0 && <p className="text-sm text-muted-foreground">還沒有任何項目。</p>}
          </div>
          <button type="button" onClick={onOpenCatalog} className="mt-2.5 text-xs text-muted-foreground underline-offset-4 hover:text-accent hover:underline">
            找不到要的項目？到項目設定新增
          </button>
        </div>

        <div className="grid grid-cols-1 gap-4 sm:grid-cols-[10rem_1fr]">
          <div>
            <Label htmlFor="line-amount" className="mb-1.5 block">金額</Label>
            <div className="flex items-center gap-2">
              <Input
                id="line-amount"
                inputMode="numeric"
                autoComplete="off"
                value={amountText}
                onChange={(e) => setAmountText(e.target.value)}
                onKeyDown={(e) => e.key === "Enter" && save()}
                placeholder="0"
                className="h-10 text-right text-lg tabular-nums md:h-10"
              />
              <span className="shrink-0 text-sm text-muted-foreground">元</span>
            </div>
          </div>
          <div>
            <Label htmlFor="line-note" className="mb-1.5 block">備註（選填）</Label>
            <Input
              id="line-note"
              value={note}
              maxLength={60}
              onChange={(e) => setNote(e.target.value)}
              placeholder="例：憑發票、11/5 借"
              className="h-10 md:h-10"
            />
          </div>
        </div>

        {willOverwrite && (
          <p className="rounded-md border border-border border-l-4 border-l-warning bg-card px-3 py-2 text-xs text-foreground">
            {person.name} 已經有這個每月固定項目，儲存後會改成新的金額。
          </p>
        )}
      </div>
    </Modal>
  );
}

/* ------------------------------------------------------------------ */
/* 勞健保                                                               */
/* ------------------------------------------------------------------ */

function InsuranceDialog({
  person,
  current,
  rules,
  thisMonth,
  onClose,
}: {
  person: ItemsPerson;
  current: EmployeeInsurance | null;
  rules: InsuranceRules;
  thisMonth: string;
  onClose: () => void;
}) {
  const router = useRouter();
  const [isPending, startTransition] = useTransition();
  const grades = useMemo(() => {
    const list = normalizeGrades(rules.grades);
    // 之前存的金額不在清單裡(級距表改版)也要選得到
    if (current?.mode === "grade" && current.insured_salary > 0 && !list.includes(current.insured_salary)) {
      return normalizeGrades([...list, current.insured_salary]);
    }
    return list;
  }, [rules.grades, current]);

  const [mode, setMode] = useState<InsuranceMode>(current?.mode ?? "grade");
  const [salary, setSalary] = useState<number>(current?.mode === "grade" && current.insured_salary > 0 ? current.insured_salary : (grades[0] ?? 0));
  const [dependents, setDependents] = useState<number>(current?.dependents ?? 0);
  const [fixedText, setFixedText] = useState(current?.mode === "fixed" ? String(current.fixed_amount) : "");

  const fixed = parseAmount(fixedText);
  const breakdown = insuranceBreakdown(
    { mode, insured_salary: salary, dependents, fixed_amount: fixed ?? 0 },
    rules,
  );
  const maxDep = rules.health_max_dependents;

  function save() {
    if (mode === "grade" && !(salary > 0)) return toast.error("請選投保薪資");
    if (mode === "fixed" && fixed === null) return toast.error("請填每月要扣的金額");
    startTransition(async () => {
      const res = await saveInsuranceAction({
        userId: person.id,
        mode,
        insuredSalary: mode === "grade" ? salary : 0,
        dependents: mode === "grade" ? dependents : 0,
        fixedAmount: mode === "fixed" ? (fixed ?? 0) : 0,
      });
      if (res.ok) {
        toast.success("勞健保已更新");
        onClose();
        router.refresh();
      } else toast.error(res.error);
    });
  }

  return (
    <Modal
      title={`${person.name}・勞健保`}
      subtitle="每個月從薪水扣的自付額"
      onClose={onClose}
      footer={
        <>
          <span />
          <div className="flex gap-2">
            <Button type="button" variant="outline" onClick={onClose} className="border-border">取消</Button>
            <Button type="button" onClick={save} disabled={isPending}>{isPending ? "儲存中…" : "儲存"}</Button>
          </div>
        </>
      }
    >
      <div className="space-y-5">
        <Segmented
          value={mode}
          onChange={setMode}
          options={(["grade", "fixed", "none"] as const).map((m) => ({ value: m, label: INSURANCE_MODE_LABEL[m] }))}
        />

        {mode === "grade" && (
          <>
            <div className="grid grid-cols-2 gap-4">
              <div>
                <Label htmlFor="ins-salary" className="mb-1.5 block">投保薪資</Label>
                <select
                  id="ins-salary"
                  value={salary}
                  onChange={(e) => setSalary(Number(e.target.value))}
                  className="h-10 w-full rounded-md border border-border bg-white px-3 text-sm tabular-nums text-foreground focus:border-primary focus:outline-none"
                >
                  {grades.map((g) => (
                    <option key={g} value={g}>
                      {g.toLocaleString("zh-TW")}
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <Label className="mb-1.5 block">健保眷屬</Label>
                <div className="inline-flex h-10 items-center rounded-md border border-border bg-white">
                  <button
                    type="button"
                    onClick={() => setDependents(Math.max(0, dependents - 1))}
                    disabled={dependents <= 0}
                    className="flex h-full w-10 items-center justify-center text-muted-foreground hover:text-accent disabled:opacity-30"
                    aria-label="少一位眷屬"
                  >
                    <Minus className="size-4" />
                  </button>
                  <span className="min-w-[3.5rem] text-center text-sm font-medium tabular-nums text-primary">{dependents} 人</span>
                  <button
                    type="button"
                    onClick={() => setDependents(Math.min(maxDep, dependents + 1))}
                    disabled={dependents >= maxDep}
                    className="flex h-full w-10 items-center justify-center text-muted-foreground hover:text-accent disabled:opacity-30"
                    aria-label="多一位眷屬"
                  >
                    <Plus className="size-4" />
                  </button>
                </div>
              </div>
            </div>
            <p className="-mt-2 text-xs text-muted-foreground">眷屬是跟著這個人一起保健保的家人，最多算 {maxDep} 位。</p>

            <dl className="rounded-md border border-border bg-surface px-4 py-3 text-sm">
              <div className="flex items-baseline justify-between py-1">
                <dt className="text-foreground">勞保（含就保）</dt>
                <dd className="tabular-nums text-foreground">{formatNTD(breakdown.labor)}</dd>
              </div>
              <div className="flex items-baseline justify-between py-1">
                <dt className="text-foreground">
                  健保
                  {breakdown.heads > 1 && (
                    <span className="ml-2 text-xs text-muted-foreground">
                      {formatNTD(breakdown.healthPerHead)} × {breakdown.heads} 人
                    </span>
                  )}
                </dt>
                <dd className="tabular-nums text-foreground">{formatNTD(breakdown.health)}</dd>
              </div>
              <div className="mt-1 flex items-baseline justify-between border-t border-border pt-2">
                <dt className="font-medium text-primary">每月扣</dt>
                <dd className="text-xl font-semibold tabular-nums text-primary">{formatNTD(breakdown.total)}</dd>
              </div>
            </dl>
          </>
        )}

        {mode === "fixed" && (
          <div>
            <Label htmlFor="ins-fixed" className="mb-1.5 block">每月扣多少</Label>
            <div className="flex items-center gap-2">
              <Input
                id="ins-fixed"
                inputMode="numeric"
                autoComplete="off"
                value={fixedText}
                onChange={(e) => setFixedText(e.target.value)}
                onKeyDown={(e) => e.key === "Enter" && save()}
                placeholder="0"
                className="h-10 max-w-[10rem] text-right text-lg tabular-nums md:h-10"
              />
              <span className="text-sm text-muted-foreground">元</span>
            </div>
            <p className="mt-2 text-xs text-muted-foreground">月中到職、離職要按天數算的月份，或金額跟級距表對不上時用這個。</p>
          </div>
        )}

        {mode === "none" && (
          <p className="rounded-md border border-border bg-surface px-4 py-3 text-sm text-foreground">
            這個人的勞健保不在公司保（例如在工會投保），薪水不扣。
          </p>
        )}

        <InsuredCompany person={person} now={person.insured.now} history={person.insured.history} thisMonth={thisMonth} />
      </div>
    </Modal>
  );
}

/* ------------------------------------------------------------------ */
/* 項目設定(目錄)                                                      */
/* ------------------------------------------------------------------ */

function CatalogDialog({ items, readOnly, onClose }: { items: PayItem[]; readOnly: boolean; onClose: () => void }) {
  const router = useRouter();
  const [isPending, startTransition] = useTransition();
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editName, setEditName] = useState("");
  const [editKind, setEditKind] = useState<PayItemKind>("add");
  const [newName, setNewName] = useState("");
  const [newKind, setNewKind] = useState<PayItemKind>("add");
  const sorted = sortPayItems(items);

  function run(input: Parameters<typeof savePayItemAction>[0], okText: string, after?: () => void) {
    startTransition(async () => {
      const res = await savePayItemAction(input);
      if (res.ok) {
        toast.success(okText);
        after?.();
        router.refresh();
      } else toast.error(res.error);
    });
  }

  function add() {
    const name = newName.trim();
    if (!name) return toast.error("請填項目名稱");
    run({ name, kind: newKind, isActive: true }, `已新增「${name}」`, () => setNewName(""));
  }

  return (
    <Modal
      wide
      title="項目設定"
      subtitle="加一筆時可以選的項目。停用之後，每月固定的那幾筆也不再算；已結算的月份不變。"
      onClose={onClose}
      footer={
        <>
          <span className="text-xs text-muted-foreground">勞健保不用加在這裡，系統會照每個人的投保級距自動算。</span>
          <Button type="button" variant="outline" onClick={onClose} className="shrink-0 border-border">完成</Button>
        </>
      }
    >
      <div className="grid grid-cols-1 gap-x-6 gap-y-5 sm:grid-cols-2">
        {PAY_ITEM_KINDS.map((kind) => {
          const list = sorted.filter((i) => i.kind === kind);
          return (
            <div key={kind}>
              <div className={`mb-1 text-xs font-semibold tracking-wider ${kind === "deduct" ? RED : "text-success"}`}>
                {PAY_ITEM_KIND_LABEL[kind]}
              </div>
              <ul className="divide-y divide-divider border-y border-divider">
                {list.map((i) => (
                  <li key={i.id} className="flex min-h-11 items-center gap-2 py-1.5">
                    {editingId === i.id ? (
                      <>
                        <Input
                          value={editName}
                          maxLength={20}
                          autoFocus
                          onChange={(e) => setEditName(e.target.value)}
                          onKeyDown={(e) => {
                            if (e.key === "Enter") run({ id: i.id, name: editName, kind: editKind, isActive: i.is_active }, "已更新", () => setEditingId(null));
                            if (e.key === "Escape") {
                              e.stopPropagation();
                              setEditingId(null);
                            }
                          }}
                          className="h-8 min-w-0 flex-1 md:h-8"
                        />
                        <select
                          value={editKind}
                          onChange={(e) => setEditKind(e.target.value as PayItemKind)}
                          aria-label="加項或扣項"
                          className="h-8 shrink-0 rounded-md border border-border bg-white px-1.5 text-xs text-foreground"
                        >
                          {PAY_ITEM_KINDS.map((k) => (
                            <option key={k} value={k}>
                              {PAY_ITEM_KIND_LABEL[k]}
                            </option>
                          ))}
                        </select>
                        <button
                          type="button"
                          disabled={isPending}
                          onClick={() => run({ id: i.id, name: editName, kind: editKind, isActive: i.is_active }, "已更新", () => setEditingId(null))}
                          className="shrink-0 text-xs font-medium text-primary hover:text-accent"
                        >
                          存
                        </button>
                        <button type="button" onClick={() => setEditingId(null)} className="shrink-0 text-xs text-muted-foreground hover:text-accent">
                          取消
                        </button>
                      </>
                    ) : (
                      <>
                        <span className={`min-w-0 flex-1 truncate text-sm ${i.is_active ? "text-foreground" : "text-faint line-through"}`}>{i.name}</span>
                        {!readOnly && (
                          <>
                            <button
                              type="button"
                              onClick={() => {
                                setEditingId(i.id);
                                setEditName(i.name);
                                setEditKind(i.kind);
                              }}
                              className="shrink-0 text-xs text-muted-foreground underline-offset-4 hover:text-accent hover:underline"
                            >
                              修改
                            </button>
                            <button
                              type="button"
                              disabled={isPending}
                              onClick={() =>
                                run(
                                  { id: i.id, name: i.name, kind: i.kind, isActive: !i.is_active },
                                  i.is_active ? `已停用「${i.name}」` : `已啟用「${i.name}」`,
                                )
                              }
                              className="shrink-0 text-xs text-muted-foreground underline-offset-4 hover:text-accent hover:underline"
                            >
                              {i.is_active ? "停用" : "啟用"}
                            </button>
                          </>
                        )}
                      </>
                    )}
                  </li>
                ))}
                {list.length === 0 && <li className="py-3 text-sm text-muted-foreground">還沒有{PAY_ITEM_KIND_LABEL[kind]}</li>}
              </ul>
            </div>
          );
        })}
      </div>

      {!readOnly && (
        <div className="mt-6 rounded-md border border-border bg-surface px-4 py-3.5">
          <Label htmlFor="new-item" className="mb-1.5 block">新增項目</Label>
          <div className="flex flex-wrap items-center gap-2">
            <Input
              id="new-item"
              value={newName}
              maxLength={20}
              onChange={(e) => setNewName(e.target.value)}
              onKeyDown={(e) => e.key === "Enter" && add()}
              placeholder="例：全勤獎金"
              className="h-10 min-w-[9rem] flex-1 bg-white md:h-10"
            />
            <div className="w-36 shrink-0">
              <Segmented
                value={newKind}
                onChange={setNewKind}
                options={PAY_ITEM_KINDS.map((k) => ({ value: k, label: PAY_ITEM_KIND_LABEL[k] }))}
              />
            </div>
            <Button type="button" onClick={add} disabled={isPending} className="h-10 shrink-0">
              新增
            </Button>
          </div>
        </div>
      )}
    </Modal>
  );
}
