"use client";

import { useId, useState, type ReactNode } from "react";
import Link from "next/link";
import { toast } from "sonner";
import {
  CalendarCheck,
  CheckCircle2,
  ClipboardCheck,
  Download,
  FilePlus2,
  FileSignature,
  FolderCog,
  Loader2,
  PenLine,
  TriangleAlert,
  Undo2,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { ExcelDownloadButton } from "@/components/excel-download-button";
import { BulkPdfDownloadButton } from "@/components/bulk-pdf-download-button";
import { COMPANIES } from "@/lib/companies";
import { links } from "@/lib/links";
import { STAGE_LABEL } from "@/lib/approvals/stages";
import {
  CASE_FIELD_LABEL,
  CASE_STATUS_LABEL,
  type ActionCard,
  type CaseFieldKey,
} from "@/lib/ask/action-card-types";
import { rejectStageAction } from "@/app/(app)/approvals/[id]/actions";
import { approveLeaveAction, rejectLeaveAction } from "@/app/(app)/leaves/actions";
import { patchCaseAction } from "@/app/(app)/cases/[id]/edit/actions";
import { setCaseStatusAction } from "@/app/(app)/cases/[id]/status-actions";
import {
  createExtraOrUnsignedAction,
  markUnsignedAsSignedAction,
} from "@/app/(app)/cases/[id]/work-items-actions";
import { createExtraContractAction } from "@/app/(app)/cases/[id]/extra-contracts-actions";
import {
  getCaseMonthlyReportXlsxAction,
  getCaseWorkItemsXlsxAction,
} from "@/app/(app)/cases/[id]/excel-actions";
import { getCrossCaseSummaryXlsxAction } from "@/app/(app)/reports/reports-actions";

/**
 * AI 問答的確認卡（2026-12-16）。卡片內容是伺服器（lib/ask/action-cards.ts）用提問者本人的權限讀出來的；
 * 按鈕呼叫的是**原本那一支 server action** — 權限、狀態檢查、通知全部照舊。AI 不會按這些按鈕。
 * 卡片按過一次就變成「已完成」，不能重按（重新整理頁面後卡片就不見了，要再做請再問一次）。
 */

type Result = { ok: true } | { ok: false; error: string };

const NT = (n: number | null | undefined) =>
  n === null || n === undefined ? "—" : `NT$${Math.round(n).toLocaleString("zh-TW")}`;

const fieldClass =
  "flex min-h-11 w-full rounded-md border border-border bg-white px-3 py-2 text-base text-foreground outline-none focus-visible:border-accent focus-visible:ring-2 focus-visible:ring-accent/30 md:text-sm";

/* ------------------------------------------------------------------ */
/* 外框                                                                */
/* ------------------------------------------------------------------ */

function Shell({
  icon,
  title,
  children,
  footerNote,
  action,
}: {
  icon: ReactNode;
  title: string;
  children: ReactNode;
  footerNote?: ReactNode;
  action?: ReactNode;
}) {
  return (
    <div className="mt-3 rounded-md border border-border border-t-2 border-t-copper bg-background p-4">
      <p className="mb-3 flex items-center gap-2 font-semibold text-primary">
        {icon}
        {title}
      </p>
      <div className="space-y-3">{children}</div>
      {(footerNote || action) && (
        <div className="mt-4 flex flex-wrap items-center justify-between gap-2 border-t border-divider pt-3">
          <span className="text-xs text-muted-foreground">{footerNote}</span>
          {action}
        </div>
      )}
    </div>
  );
}

function Rows({ rows }: { rows: [string, ReactNode][] }) {
  return (
    <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1.5 text-sm">
      {rows.map(([k, v]) => (
        <div key={k} className="contents">
          <dt className="text-muted-foreground">{k}</dt>
          <dd className="text-foreground">{v}</dd>
        </div>
      ))}
    </dl>
  );
}

function Done({ text, href, hrefLabel }: { text: string; href?: string; hrefLabel?: string }) {
  return (
    <div className="mt-3 flex flex-wrap items-center gap-2 rounded-md border border-border border-l-4 border-l-success bg-card px-4 py-3 text-sm">
      <CheckCircle2 className="size-4 shrink-0 text-success" aria-hidden />
      <span>{text}</span>
      {href && (
        <Link href={href} className="font-medium text-accent underline underline-offset-2 hover:text-accent-hover">
          {hrefLabel ?? "打開看看"}
        </Link>
      )}
    </div>
  );
}

/** 按鈕＋執行中＋錯誤訊息。run 回 ok 之後由呼叫端切成「已完成」 */
function useRunner() {
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  async function run(fn: () => Promise<Result>, okToast: string): Promise<boolean> {
    if (pending) return false;
    setPending(true);
    setError(null);
    try {
      const r = await fn();
      if (r.ok) {
        toast.success(okToast);
        return true;
      }
      setError(r.error);
      return false;
    } catch (e) {
      setError(e instanceof Error && e.message ? e.message : "沒有成功（可能是連線中斷），請到該頁確認後再試");
      return false;
    } finally {
      setPending(false);
    }
  }
  return { pending, error, run };
}

function ErrorLine({ error }: { error: string | null }) {
  if (!error) return null;
  return (
    <p className="flex items-start gap-2 text-sm text-danger-strong">
      <TriangleAlert className="mt-0.5 size-4 shrink-0" aria-hidden />
      {error}
    </p>
  );
}

function RunButton({
  pending,
  disabled,
  onClick,
  icon,
  children,
  destructive,
}: {
  pending: boolean;
  disabled?: boolean;
  onClick: () => void;
  icon: ReactNode;
  children: ReactNode;
  destructive?: boolean;
}) {
  return (
    <Button
      type="button"
      variant={destructive ? "destructive" : "default"}
      onClick={onClick}
      disabled={pending || disabled}
      className="min-h-11"
    >
      {pending ? <Loader2 className="size-4 animate-spin" aria-hidden /> : icon}
      {pending ? "處理中…" : children}
    </Button>
  );
}

/* ------------------------------------------------------------------ */
/* 各種卡片                                                             */
/* ------------------------------------------------------------------ */

type CardOf<K extends ActionCard["kind"]> = Extract<ActionCard, { kind: K }>;

function RejectLogCard({ card }: { card: CardOf<"reject_log"> }) {
  const uid = useId();
  const [reason, setReason] = useState(card.reason);
  const [done, setDone] = useState(false);
  const { pending, error, run } = useRunner();
  if (done) return <Done text="已退回，主任會收到通知與原因。" href={links.log(card.logId)} hrefLabel="打開日誌" />;
  return (
    <Shell
      icon={<Undo2 className="size-4 text-copper" aria-hidden />}
      title="退回施工日誌（按下去才會退回）"
      footerNote="退回後主任要修改再重送；原因會寫進簽核紀錄。"
      action={
        <RunButton
          destructive
          pending={pending}
          disabled={!reason.trim()}
          icon={<Undo2 className="size-4" aria-hidden />}
          onClick={async () => {
            const ok = await run(() => rejectStageAction({ logId: card.logId, comment: reason.trim() }), "日誌已退回");
            if (ok) setDone(true);
          }}
        >
          退回這份
        </RunButton>
      }
    >
      <Rows
        rows={[
          ["案件", <Link key="l" href={links.approval(card.logId)} className="text-accent underline underline-offset-2">{card.caseName}</Link>],
          ["日期", card.logDate],
          ["主任", card.supervisor],
          ["你的關卡", STAGE_LABEL[card.stage]],
        ]}
      />
      <div className="space-y-1.5">
        <Label htmlFor={`${uid}-reason`}>退回原因（主任會看到）</Label>
        <textarea
          id={`${uid}-reason`}
          value={reason}
          onChange={(e) => setReason(e.target.value)}
          rows={3}
          maxLength={500}
          className={fieldClass}
        />
      </div>
      <ErrorLine error={error} />
    </Shell>
  );
}

function LeaveDecisionCard({ card }: { card: CardOf<"leave_decision"> }) {
  const uid = useId();
  const [comment, setComment] = useState(card.comment);
  const [done, setDone] = useState(false);
  const { pending, error, run } = useRunner();
  const approve = card.decision === "approve";
  if (done)
    return (
      <Done
        text={approve ? "假單已核准（有下一關會送給下一位，最後一關就完成）。" : "假單已退回，申請人會收到通知。"}
        href={links.leave(card.requestId)}
        hrefLabel="打開假單"
      />
    );
  return (
    <Shell
      icon={<CalendarCheck className="size-4 text-copper" aria-hidden />}
      title={approve ? "核准假單（按下去才會核准）" : "退回假單（按下去才會退回）"}
      footerNote="假單簽核不用手寫簽名。"
      action={
        <RunButton
          destructive={!approve}
          pending={pending}
          disabled={!approve && !comment.trim()}
          icon={approve ? <CheckCircle2 className="size-4" aria-hidden /> : <Undo2 className="size-4" aria-hidden />}
          onClick={async () => {
            const input = { requestId: card.requestId, comment: comment.trim() };
            const ok = await run(
              () => (approve ? approveLeaveAction(input) : rejectLeaveAction(input)),
              approve ? "假單已核准" : "假單已退回",
            );
            if (ok) setDone(true);
          }}
        >
          {approve ? "核准" : "退回"}
        </RunButton>
      }
    >
      <Rows
        rows={[
          ["申請人", <Link key="l" href={links.leave(card.requestId)} className="text-accent underline underline-offset-2">{card.applicant}</Link>],
          ["假別", card.leaveType],
          ["期間", card.period],
          ["時數", card.hours === null ? "—" : `${card.hours} 小時`],
        ]}
      />
      <div className="space-y-1.5">
        <Label htmlFor={`${uid}-comment`}>{approve ? "意見（選填）" : "退回原因（申請人會看到）"}</Label>
        <Input id={`${uid}-comment`} value={comment} onChange={(e) => setComment(e.target.value)} maxLength={500} />
      </div>
      <ErrorLine error={error} />
    </Shell>
  );
}

function CaseUpdateCard({ card }: { card: CardOf<"case_update"> }) {
  const uid = useId();
  const [after, setAfter] = useState<Record<string, string>>(() =>
    Object.fromEntries(card.changes.map((c) => [c.field, c.after])),
  );
  const [done, setDone] = useState(false);
  const { pending, error, run } = useRunner();
  if (done) return <Done text="案件資料改好了。" href={links.case(card.caseId)} hrefLabel="打開案件" />;

  const input = (field: CaseFieldKey) => {
    const id = `${uid}-${field}`;
    const common = { id, value: after[field] ?? "", "aria-label": `${CASE_FIELD_LABEL[field]}改成` };
    const onChange = (e: React.ChangeEvent<HTMLInputElement | HTMLSelectElement>) =>
      setAfter((p) => ({ ...p, [field]: e.target.value }));
    if (field === "company")
      return (
        <select {...common} onChange={onChange} className={fieldClass}>
          {COMPANIES.map((c) => (
            <option key={c} value={c}>
              {c}
            </option>
          ))}
        </select>
      );
    if (field === "started_at" || field === "expected_end") return <Input {...common} type="date" onChange={onChange} />;
    return <Input {...common} onChange={onChange} />;
  };

  return (
    <Shell
      icon={<FolderCog className="size-4 text-copper" aria-hidden />}
      title="修改案件資料（按下去才會改）"
      footerNote={<Link href={links.caseEdit(card.caseId)} className="underline underline-offset-2">要改其他欄位或座標到編輯頁</Link>}
      action={
        <RunButton
          pending={pending}
          icon={<PenLine className="size-4" aria-hidden />}
          onClick={async () => {
            const ok = await run(() => patchCaseAction({ caseId: card.caseId, ...after }), "案件資料已更新");
            if (ok) setDone(true);
          }}
        >
          儲存修改
        </RunButton>
      }
    >
      <p className="text-sm">
        <Link href={links.case(card.caseId)} className="font-medium text-accent underline underline-offset-2">
          {card.caseName}
        </Link>
      </p>
      <div className="overflow-x-auto rounded-md border border-border">
        <table className="w-full border-collapse text-sm">
          <thead className="bg-surface">
            <tr>
              <th className="px-3 py-2 text-left font-semibold text-primary">欄位</th>
              <th className="px-3 py-2 text-left font-semibold text-primary">現在</th>
              <th className="px-3 py-2 text-left font-semibold text-primary">改成</th>
            </tr>
          </thead>
          <tbody>
            {card.changes.map((c) => (
              <tr key={c.field} className="border-t border-divider align-middle">
                <td className="whitespace-nowrap px-3 py-2">{CASE_FIELD_LABEL[c.field]}</td>
                <td className="px-3 py-2 text-muted-foreground">{c.before || "（空白）"}</td>
                <td className="min-w-[12rem] px-3 py-2">{input(c.field)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <ErrorLine error={error} />
    </Shell>
  );
}

function CaseStatusCard({ card }: { card: CardOf<"case_status"> }) {
  const [done, setDone] = useState(false);
  const { pending, error, run } = useRunner();
  if (done) return <Done text={`已改成「${CASE_STATUS_LABEL[card.to]}」。`} href={links.case(card.caseId)} hrefLabel="打開案件" />;
  const cl = card.checklist;
  const warnings: string[] = [];
  if (cl) {
    if (cl.unquotedCount) warnings.push(`${cl.unquotedCount} 項未簽約項目還沒報價`);
    if (cl.unsignedCount) warnings.push(`${cl.unsignedCount} 項未簽約項目還沒簽約：${cl.unsignedNames.join("、")}${cl.unsignedCount > cl.unsignedNames.length ? "…" : ""}`);
    if (cl.pendingLogCount) warnings.push(`${cl.pendingLogCount} 份日誌還在簽核中`);
    if (cl.draftLogCount) warnings.push(`${cl.draftLogCount} 份日誌草稿主任還沒送出`);
    if (cl.pendingReportCount) warnings.push(`${cl.pendingReportCount} 則現場回報還沒處理`);
  }
  return (
    <Shell
      icon={<FolderCog className="size-4 text-copper" aria-hidden />}
      title="改案件狀態（按下去才會改）"
      footerNote={card.to === "closed" ? "結案之後隨時可以再改回進行中。" : undefined}
      action={
        <RunButton
          pending={pending}
          icon={<CheckCircle2 className="size-4" aria-hidden />}
          onClick={async () => {
            const ok = await run(() => setCaseStatusAction(card.caseId, card.to), `已改成「${CASE_STATUS_LABEL[card.to]}」`);
            if (ok) setDone(true);
          }}
        >
          改成{CASE_STATUS_LABEL[card.to]}
        </RunButton>
      }
    >
      <Rows
        rows={[
          ["案件", <Link key="l" href={links.case(card.caseId)} className="text-accent underline underline-offset-2">{card.caseName}</Link>],
          ["狀態", `${CASE_STATUS_LABEL[card.from]} → ${CASE_STATUS_LABEL[card.to]}`],
        ]}
      />
      {cl &&
        (warnings.length ? (
          <div className="rounded-md border border-border border-l-4 border-l-warning bg-card px-3 py-2 text-sm">
            <p className="mb-1 font-medium">結案前還有這些事沒處理（不擋結案，錢的部分要特別注意）：</p>
            <ul className="list-disc space-y-0.5 pl-5">
              {warnings.map((w) => (
                <li key={w}>{w}</li>
              ))}
            </ul>
          </div>
        ) : (
          <p className="text-sm text-muted-foreground">結案檢查：未簽約項目、簽核中的日誌、現場回報都處理完了。</p>
        ))}
      <ErrorLine error={error} />
    </Shell>
  );
}

function ExtraItemCard({ card }: { card: CardOf<"extra_item"> }) {
  const uid = useId();
  const [f, setF] = useState({
    kind: card.itemKind,
    name: card.name,
    unit: card.unit,
    quantity: card.quantity,
    unitPrice: card.unitPrice,
    brandNote: card.brandNote,
  });
  const [done, setDone] = useState(false);
  const { pending, error, run } = useRunner();
  if (done) return <Done text="項目已新增到案件。" href={links.case(card.caseId)} hrefLabel="打開案件" />;
  const set = (k: keyof typeof f) => (e: React.ChangeEvent<HTMLInputElement | HTMLSelectElement>) =>
    setF((p) => ({ ...p, [k]: e.target.value }));
  const qty = Number(f.quantity);
  const price = Number(f.unitPrice);
  const total = f.quantity && f.unitPrice && Number.isFinite(qty * price) ? qty * price : null;

  return (
    <Shell
      icon={<FilePlus2 className="size-4 text-copper" aria-hidden />}
      title="新增合約外／未簽約項目（按下去才會新增）"
      footerNote={`案件：${card.caseName}`}
      action={
        <RunButton
          pending={pending}
          disabled={!f.name.trim()}
          icon={<FilePlus2 className="size-4" aria-hidden />}
          onClick={async () => {
            const fd = new FormData();
            fd.set("case_id", card.caseId);
            fd.set("kind", f.kind);
            fd.set("name", f.name);
            fd.set("unit", f.unit);
            fd.set("quantity", f.quantity);
            fd.set("unit_price", f.unitPrice);
            fd.set("brand_note", f.brandNote);
            const ok = await run(async () => {
              const r = await createExtraOrUnsignedAction(fd);
              return r.ok ? { ok: true } : r;
            }, "項目已新增");
            if (ok) setDone(true);
          }}
        >
          新增項目
        </RunButton>
      }
    >
      <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
        <div className="col-span-2 space-y-1.5">
          <Label htmlFor={`${uid}-kind`}>種類</Label>
          <select id={`${uid}-kind`} value={f.kind} onChange={set("kind")} className={fieldClass}>
            <option value="unsigned">未簽約臨時項目（先做、還沒簽約）</option>
            <option value="extra">合約外（已談好、另外請款）</option>
          </select>
        </div>
        <div className="col-span-2 space-y-1.5">
          <Label htmlFor={`${uid}-name`}>名稱 *</Label>
          <Input id={`${uid}-name`} value={f.name} onChange={set("name")} maxLength={500} />
        </div>
        <div className="space-y-1.5">
          <Label htmlFor={`${uid}-unit`}>單位</Label>
          <Input id={`${uid}-unit`} value={f.unit} onChange={set("unit")} maxLength={40} />
        </div>
        <div className="space-y-1.5">
          <Label htmlFor={`${uid}-qty`}>數量</Label>
          <Input id={`${uid}-qty`} inputMode="decimal" value={f.quantity} onChange={set("quantity")} />
        </div>
        <div className="space-y-1.5">
          <Label htmlFor={`${uid}-price`}>單價</Label>
          <Input id={`${uid}-price`} inputMode="decimal" value={f.unitPrice} onChange={set("unitPrice")} placeholder="還沒報價就空白" />
        </div>
        <div className="space-y-1.5">
          <span className="text-sm font-medium">複價</span>
          <p className="flex min-h-11 items-center text-sm">{NT(total)}</p>
        </div>
        <div className="col-span-2 space-y-1.5 md:col-span-4">
          <Label htmlFor={`${uid}-brand`}>品牌／規格</Label>
          <Input id={`${uid}-brand`} value={f.brandNote} onChange={set("brandNote")} maxLength={500} />
        </div>
      </div>
      <ErrorLine error={error} />
    </Shell>
  );
}

function MarkSignedCard({ card }: { card: CardOf<"mark_signed"> }) {
  const uid = useId();
  const [note, setNote] = useState(card.contractNote);
  const [done, setDone] = useState(false);
  const { pending, error, run } = useRunner();
  if (done) return <Done text="已標記為已簽約（變成合約外項目）。" href={links.case(card.caseId)} hrefLabel="打開案件" />;
  return (
    <Shell
      icon={<FileSignature className="size-4 text-copper" aria-hidden />}
      title="未簽約項目 → 已簽約（按下去才會改）"
      action={
        <RunButton
          pending={pending}
          disabled={!note.trim()}
          icon={<FileSignature className="size-4" aria-hidden />}
          onClick={async () => {
            const fd = new FormData();
            fd.set("work_item_id", card.workItemId);
            fd.set("contract_note", note.trim());
            const ok = await run(() => markUnsignedAsSignedAction(fd), "已標記為已簽約");
            if (ok) setDone(true);
          }}
        >
          標記已簽約
        </RunButton>
      }
    >
      <Rows
        rows={[
          ["案件", <Link key="l" href={links.case(card.caseId)} className="text-accent underline underline-offset-2">{card.caseName}</Link>],
          ["項目", card.itemName],
          ["數量", card.quantity === null ? "—" : `${card.quantity} ${card.unit ?? ""}`],
          ["單價", NT(card.unitPrice)],
          ["複價", NT(card.totalPrice)],
        ]}
      />
      <div className="space-y-1.5">
        <Label htmlFor={`${uid}-note`}>簽約備註</Label>
        <Input id={`${uid}-note`} value={note} onChange={(e) => setNote(e.target.value)} maxLength={500} />
      </div>
      <ErrorLine error={error} />
    </Shell>
  );
}

function ExtraContractCard({ card }: { card: CardOf<"extra_contract"> }) {
  const uid = useId();
  const [f, setF] = useState({ name: card.name, bundlePrice: card.bundlePrice, note: card.note });
  const [done, setDone] = useState(false);
  const { pending, error, run } = useRunner();
  if (done) return <Done text="追加合約建好了，這幾項已改成已簽約。" href={links.case(card.caseId)} hrefLabel="打開案件" />;
  const sum = card.items.reduce((s, i) => s + (i.totalPrice ?? 0), 0);
  const set = (k: keyof typeof f) => (e: React.ChangeEvent<HTMLInputElement>) => setF((p) => ({ ...p, [k]: e.target.value }));
  return (
    <Shell
      icon={<FileSignature className="size-4 text-copper" aria-hidden />}
      title="建立追加合約（按下去才會建）"
      footerNote={`案件：${card.caseName}`}
      action={
        <RunButton
          pending={pending}
          disabled={!f.name.trim()}
          icon={<FileSignature className="size-4" aria-hidden />}
          onClick={async () => {
            const fd = new FormData();
            fd.set("case_id", card.caseId);
            fd.set("name", f.name);
            fd.set("bundle_price", f.bundlePrice);
            fd.set("note", f.note);
            fd.set("work_item_ids", JSON.stringify(card.items.map((i) => i.id)));
            const ok = await run(async () => {
              const r = await createExtraContractAction(fd);
              return r.ok ? { ok: true } : r;
            }, "追加合約已建立");
            if (ok) setDone(true);
          }}
        >
          建立追加合約
        </RunButton>
      }
    >
      <ul className="divide-y divide-divider rounded-md border border-border text-sm">
        {card.items.map((i) => (
          <li key={i.id} className="flex justify-between gap-3 px-3 py-2">
            <span>{i.name}</span>
            <span className="tabular-nums text-muted-foreground">{NT(i.totalPrice)}</span>
          </li>
        ))}
        <li className="flex justify-between gap-3 bg-surface px-3 py-2 font-medium">
          <span>各項複價合計</span>
          <span className="tabular-nums">{NT(sum)}</span>
        </li>
      </ul>
      <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
        <div className="space-y-1.5 md:col-span-2">
          <Label htmlFor={`${uid}-name`}>合約名稱 *</Label>
          <Input id={`${uid}-name`} value={f.name} onChange={set("name")} maxLength={200} />
        </div>
        <div className="space-y-1.5">
          <Label htmlFor={`${uid}-price`}>談定總價</Label>
          <Input id={`${uid}-price`} inputMode="decimal" value={f.bundlePrice} onChange={set("bundlePrice")} placeholder="空白＝用各項合計" />
        </div>
        <div className="space-y-1.5">
          <Label htmlFor={`${uid}-note`}>備註</Label>
          <Input id={`${uid}-note`} value={f.note} onChange={set("note")} maxLength={1000} />
        </div>
      </div>
      <ErrorLine error={error} />
    </Shell>
  );
}

function BatchApproveCard({ card }: { card: CardOf<"batch_approve"> }) {
  return (
    <Shell
      icon={<ClipboardCheck className="size-4 text-copper" aria-hidden />}
      title={`整理好要${STAGE_LABEL[card.stage]}的 ${card.logs.length} 份`}
      footerNote="簽名要你在批簽頁自己簽（或蓋你的圖章），AI 不會替你簽。"
      action={
        <Button asChild className="min-h-11">
          <Link href={links.approvalsPreselect(card.logs.map((l) => l.id))}>
            <ClipboardCheck className="size-4" aria-hidden />
            打開批簽頁（已勾好）
          </Link>
        </Button>
      }
    >
      <ul className="max-h-72 divide-y divide-divider overflow-y-auto rounded-md border border-border text-sm">
        {card.logs.map((l) => (
          <li key={l.id} className="flex flex-wrap items-center justify-between gap-x-3 gap-y-0.5 px-3 py-2">
            <Link href={links.approval(l.id)} className="font-medium text-accent underline underline-offset-2">
              {l.caseName}
            </Link>
            <span className="text-muted-foreground">
              {l.logDate}・{l.supervisor}
            </span>
          </li>
        ))}
      </ul>
    </Shell>
  );
}

function DownloadCard({ card }: { card: CardOf<"download"> }) {
  const s = card.spec;
  let title = "";
  let detail = "";
  let button: ReactNode = null;
  if (s.what === "case_work_items") {
    title = "工項表 Excel";
    detail = s.caseName;
    button = <ExcelDownloadButton label="下載 Excel" size="default" variant="default" onFetch={() => getCaseWorkItemsXlsxAction(s.caseId)} />;
  } else if (s.what === "case_monthly") {
    title = "案件月報 Excel";
    detail = `${s.caseName}　${s.year} 年 ${s.month} 月`;
    button = (
      <ExcelDownloadButton
        label="下載 Excel"
        size="default"
        variant="default"
        onFetch={() => getCaseMonthlyReportXlsxAction(s.caseId, s.year, s.month)}
      />
    );
  } else if (s.what === "cross_case") {
    title = "跨案工項總表 Excel";
    detail = s.caseNames.join("、");
    button = <ExcelDownloadButton label="下載 Excel" size="default" variant="default" onFetch={() => getCrossCaseSummaryXlsxAction(s.caseIds)} />;
  } else {
    title = `日誌 PDF 打包（${s.logIds.length} 份）`;
    detail = `${s.title}${s.skipped ? `；另有 ${s.skipped} 份還沒核定、沒有 PDF` : ""}`;
    button = <BulkPdfDownloadButton logIds={s.logIds} label="下載 zip" />;
  }
  return (
    <Shell icon={<Download className="size-4 text-copper" aria-hidden />} title={title} footerNote="按了才會產生檔案。" action={button}>
      <p className="text-sm">{detail}</p>
    </Shell>
  );
}

export function ActionCardView({ card }: { card: ActionCard }) {
  switch (card.kind) {
    case "reject_log":
      return <RejectLogCard card={card} />;
    case "leave_decision":
      return <LeaveDecisionCard card={card} />;
    case "case_update":
      return <CaseUpdateCard card={card} />;
    case "case_status":
      return <CaseStatusCard card={card} />;
    case "extra_item":
      return <ExtraItemCard card={card} />;
    case "mark_signed":
      return <MarkSignedCard card={card} />;
    case "extra_contract":
      return <ExtraContractCard card={card} />;
    case "batch_approve":
      return <BatchApproveCard card={card} />;
    case "download":
      return <DownloadCard card={card} />;
  }
}
