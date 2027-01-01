"use client";

import { useState } from "react";
import { Modal } from "@/components/payroll/modal";
import { PayModal } from "@/components/payroll/pay-modal";
import { NoticeText } from "@/components/notice-text";
import { GRADES, GRADE_REASON_MAX, gradeName, type GradeChange } from "@/lib/payroll/grades";
import type { PayProfile } from "@/lib/payroll/pay-profiles";
import { area, field, label, main, quiet, useRun } from "../../leaving/controls";
import { decideGradeAction, proposeGradeAction, type GradeNotice } from "./actions";

export type GradePerson = {
  id: string;
  name: string;
  amount: number;
  /** 現在這個日薪從哪一天起 */
  since: string;
  dueOn: string | null;
  due: boolean;
  /** 薪水對應的職等;級距沒設定 = null */
  derived: { text: string; grade: number | null; next: number | null } | null;
  /** 核定過的職等 */
  grade: number | null;
  pending: GradeChange | null;
  changes: GradeChange[];
  payHistory: PayProfile[] | null;
};

const day = (d: string) => d.replaceAll("-", "/");
const yuan = (n: number) => n.toLocaleString("zh-TW");

/** 薪水對應的職等比核定的高或低幾等 */
function gap(p: GradePerson): string | null {
  if (p.grade === null || !p.derived) return null;
  const diff = (p.derived.grade ?? 0) - p.grade;
  return diff === 0 ? null : `薪水對應的職等比較${diff > 0 ? "高" : "低"}（差 ${Math.abs(diff)} 等）`;
}

export function GradeBoard({
  people,
  owner,
  canPropose,
  hasLadder,
}: {
  people: GradePerson[];
  owner: boolean;
  canPropose: boolean;
  hasLadder: boolean;
}) {
  const [open, setOpen] = useState<string | null>(null);
  const [pay, setPay] = useState<string | null>(null);
  const [notice, setNotice] = useState<GradeNotice | null>(null);
  const waiting = people.filter((p) => p.pending);
  // 該調級的排前面
  const sorted = [...people].sort((a, b) => Number(b.due) - Number(a.due));
  const current = people.find((p) => p.id === open);
  const paying = people.find((p) => p.id === pay);

  return (
    <div className="space-y-8">
      {waiting.length > 0 && (
        <section>
          <h2 className="mb-3 text-lg font-semibold text-primary">
            等核定<span className="ml-2 text-sm font-normal tabular-nums text-muted-foreground">{waiting.length} 件</span>
          </h2>
          <ul className="grid gap-3 lg:grid-cols-2">
            {waiting.map((p) => (
              <Waiting key={p.id} person={p} owner={owner} onNotice={setNotice} />
            ))}
          </ul>
        </section>
      )}

      <section>
        {waiting.length > 0 && <h2 className="mb-3 text-lg font-semibold text-primary">每個人</h2>}
        <ul className="divide-y divide-divider overflow-hidden rounded-md border border-border bg-card">
          <li className="hidden gap-4 bg-surface px-5 py-2.5 text-sm text-muted-foreground lg:grid lg:grid-cols-[9rem_minmax(0,1.1fr)_minmax(0,1.3fr)_minmax(0,1fr)_auto]">
            <span>姓名</span>
            <span>職等</span>
            <span>日薪</span>
            <span>上次調薪</span>
            <span className="w-[13.5rem]" />
          </li>
          {sorted.map((p) => (
            <li
              key={p.id}
              className="grid gap-x-4 gap-y-2 px-5 py-3.5 lg:grid-cols-[9rem_minmax(0,1.1fr)_minmax(0,1.3fr)_minmax(0,1fr)_auto] lg:items-center"
            >
              <span className="text-base font-semibold text-primary">{p.name}</span>
              <span className="text-base text-foreground">
                {p.grade === null ? <span className="text-muted-foreground">還沒核定</span> : gradeName(p.grade)}
                {gap(p) && <span className="block text-sm text-warning-strong">{gap(p)}</span>}
              </span>
              <span className="text-base tabular-nums text-foreground">
                {yuan(p.amount)} 元{p.derived && <span className="block text-sm text-muted-foreground">對應 {p.derived.text}</span>}
              </span>
              <span className="text-sm tabular-nums text-muted-foreground">
                {day(p.since)}
                {p.due ? (
                  <span className="block font-medium text-warning-strong">可以調一級了，調完 {yuan(p.derived!.next!)} 元</span>
                ) : (
                  p.dueOn && <span className="block">{day(p.dueOn)} 提醒調一級</span>
                )}
              </span>
              <span className="flex flex-wrap gap-2 lg:w-[13.5rem] lg:justify-end">
                <button type="button" onClick={() => setOpen(p.id)} className={quiet}>
                  {canPropose && !p.pending ? "調整職等" : "看紀錄"}
                </button>
                {p.payHistory && (
                  <button type="button" onClick={() => setPay(p.id)} className={quiet}>
                    調薪
                  </button>
                )}
              </span>
            </li>
          ))}
        </ul>
        {!hasLadder && <p className="mt-3 text-sm text-muted-foreground">級距還沒設定，所以不會顯示薪水對應的職等。到「薪資規則」的「日薪級距」填。</p>}
      </section>

      {current && (
        <GradeDialog
          key={current.id}
          person={current}
          owner={owner}
          canPropose={canPropose && !current.pending}
          onClose={() => setOpen(null)}
          onNotice={(n) => {
            setOpen(null);
            setNotice(n);
          }}
        />
      )}
      {paying?.payHistory && (
        <PayModal person={{ id: paying.id, full_name: paying.name }} history={paying.payHistory} onClose={() => setPay(null)} />
      )}
      {notice && (
        <Modal
          wide
          title={`${notice.name}的職等已核定`}
          onClose={() => setNotice(null)}
          footer={
            <button type="button" onClick={() => setNotice(null)} className={`${main} ml-auto`}>
              好了
            </button>
          }
        >
          <NoticeText label={notice.announce ? "傳給本人、公司群組公告（同一段）" : "傳給本人（私訊）"} text={notice.text} />
          <p className="mt-3 text-sm text-muted-foreground">有帳號的人，系統已經送一則消息給他。</p>
        </Modal>
      )}
    </div>
  );
}

function Waiting({ person: p, owner, onNotice }: { person: GradePerson; owner: boolean; onNotice: (n: GradeNotice) => void }) {
  const { run, pending, error } = useRun();
  const c = p.pending!;
  return (
    <li className="rounded-md border border-border border-l-4 border-l-warning bg-card px-5 py-4">
      <p className="text-base font-semibold text-primary">
        {p.name}：{gradeName(c.from)} → {gradeName(c.to)}
      </p>
      <p className="mt-1 text-base text-foreground">{c.reason}</p>
      <p className="mt-1 text-sm tabular-nums text-muted-foreground">
        {day(c.proposedOn)} {c.proposedBy ?? "—"} 提出，日薪 {yuan(p.amount)} 元{p.derived && `，對應 ${p.derived.text}`}
      </p>
      {owner ? (
        <div className="mt-3 flex flex-wrap gap-2">
          <button
            type="button"
            disabled={pending}
            onClick={() => run(() => decideGradeAction({ id: c.id, approve: true }), "已核定", (r) => r.notice && onNotice(r.notice))}
            className={main}
          >
            核定
          </button>
          <button
            type="button"
            disabled={pending}
            onClick={() => run(() => decideGradeAction({ id: c.id, approve: false }), "已退回")}
            className={`${quiet} h-12`}
          >
            退回
          </button>
        </div>
      ) : (
        <p className="mt-2 text-sm text-warning-strong">等核定人核定</p>
      )}
      {error && (
        <p role="alert" className="mt-2 text-sm text-destructive">
          {error}
        </p>
      )}
    </li>
  );
}

function GradeDialog({
  person: p,
  owner,
  canPropose,
  onClose,
  onNotice,
}: {
  person: GradePerson;
  owner: boolean;
  canPropose: boolean;
  onClose: () => void;
  onNotice: (n: GradeNotice) => void;
}) {
  const { run, pending, error, setError } = useRun();
  const [to, setTo] = useState("");
  const [reason, setReason] = useState("");

  function submit() {
    if (!to) return setError("要選職等");
    if (!reason.trim()) return setError("要寫原因");
    run(
      () => proposeGradeAction({ employeeId: p.id, to: Number(to), reason }),
      owner ? "已核定" : "已送給核定人",
      (r) => (r.notice ? onNotice(r.notice) : onClose()),
    );
  }

  return (
    <Modal
      wide
      title={`${p.name}的職等`}
      onClose={onClose}
      footer={
        canPropose ? (
          <>
            <span role="alert" className="min-w-0 flex-1 text-sm text-destructive">
              {error}
            </span>
            <button type="button" onClick={submit} disabled={pending} className={main}>
              {pending ? "送出中…" : owner ? "核定" : "送給核定人"}
            </button>
          </>
        ) : undefined
      }
    >
      <div className="space-y-5">
        <p className="text-base text-foreground">
          現在：{gradeName(p.grade)}
          {p.derived && <span className="block text-sm text-muted-foreground">日薪 {yuan(p.amount)} 元，對應 {p.derived.text}</span>}
        </p>
        {canPropose && (
          <>
            <label className={label}>
              調整成
              <select value={to} onChange={(e) => setTo(e.target.value)} className={field}>
                <option value="">選職等</option>
                {GRADES.filter((g) => g.no !== p.grade).map((g) => (
                  <option key={g.no} value={g.no}>
                    T{g.no} {g.title}（{g.alias}）
                  </option>
                ))}
              </select>
            </label>
            <label className={label}>
              原因
              <textarea
                value={reason}
                onChange={(e) => setReason(e.target.value)}
                maxLength={GRADE_REASON_MAX}
                rows={2}
                placeholder="例如：帶新人、技術、態度，或做得久但不想再往上"
                className={area}
              />
            </label>
          </>
        )}
        <div>
          <p className="mb-1.5 text-sm font-medium text-foreground">紀錄</p>
          {p.changes.length === 0 ? (
            <p className="text-sm text-muted-foreground">還沒有紀錄</p>
          ) : (
            <ul className="divide-y divide-divider rounded-md border border-border">
              {p.changes.map((c) => (
                <li key={c.id} className="px-4 py-2.5 text-sm">
                  <p className="text-foreground">
                    {gradeName(c.from)} → {gradeName(c.to)}
                    <span className="ml-2 text-muted-foreground">{c.reason}</span>
                  </p>
                  <p className="tabular-nums text-muted-foreground">
                    {day(c.proposedOn)} {c.proposedBy ?? "—"} 提出
                    {c.decidedOn && `，${day(c.decidedOn)} ${c.decidedBy ?? "—"} ${c.status === "approved" ? "核定" : "退回"}`}
                    {c.status === "pending" && "，等核定"}
                  </p>
                </li>
              ))}
            </ul>
          )}
        </div>
      </div>
    </Modal>
  );
}
