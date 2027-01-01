"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import { compressPhoto } from "@/lib/compress-photo";
import type { LeaveDay } from "@/lib/leave";
import {
  NOTE_MAX,
  OTHER_MAX,
  PART_LABEL,
  REASON_MAX,
  RELATIVE_LABEL,
  STOP_LABEL,
  annualLeftAfter,
  formProblem,
  isCalendarType,
  leaveSpan,
  num,
  proofOf,
  spreadLeave,
  typeLabel,
  typesFor,
  type AnnualSource,
  type DayContext,
  type LeavePart,
  type Relative,
  type StopReason,
} from "@/lib/leaves/rules";
import { links } from "@/lib/links";
import { compUsableOn, type CompLedger } from "@/lib/overtime/comp";
import type { LeaveType } from "@/lib/types";
import { submitLeaveAction } from "../actions";

const MAX_MB = 3.5;
const field =
  "mt-1.5 block h-12 w-full rounded-md border border-border bg-white px-3 text-base outline-none focus-visible:border-accent focus-visible:ring-2 focus-visible:ring-accent/30";
const label = "block text-sm font-medium text-foreground";
const hm = (h: number) => `${String(Math.floor(h)).padStart(2, "0")}:${h % 1 ? "30" : "00"}`;

/** 一排可以點的選項 */
function Choices<T extends string>({
  title,
  options,
  value,
  onChange,
}: {
  title: string;
  options: readonly { value: T; text: string; sub?: string }[];
  value: T | null;
  onChange: (v: T) => void;
}) {
  return (
    <fieldset>
      <legend className={label}>{title}</legend>
      <div className="mt-1.5 grid grid-cols-2 gap-2 sm:flex sm:flex-wrap">
        {options.map((o) => (
          <label
            key={o.value}
            className={`flex min-h-12 cursor-pointer flex-col items-center justify-center rounded-md border px-4 py-1.5 text-center text-base has-focus-visible:ring-2 has-focus-visible:ring-accent/30 ${
              value === o.value
                ? "border-primary bg-primary text-primary-foreground"
                : "border-border bg-white text-foreground hover:border-copper"
            }`}
          >
            <input
              type="radio"
              name={title}
              value={o.value}
              checked={value === o.value}
              onChange={() => onChange(o.value)}
              className="sr-only"
            />
            {o.text}
            {o.sub && (
              <span className={`text-xs tabular-nums ${value === o.value ? "text-primary-foreground/80" : "text-muted-foreground"}`}>
                {o.sub}
              </span>
            )}
          </label>
        ))}
      </div>
    </fieldset>
  );
}

const entries = <T extends string>(map: Record<T, string>) =>
  (Object.entries(map) as [T, string][]).map(([value, text]) => ({ value, text }));

export function LeaveRequestForm({
  ctx,
  today,
  selfPlan,
  work,
  annual,
  comp,
  phone: knownPhone,
  agents,
  proxies,
  route,
  initialType,
}: {
  ctx: DayContext;
  today: string;
  /** 日薪人員每個月自己排班(換日子休要走改班) */
  selfPlan: boolean;
  /** 這個人一天的上班時間(現場、辦公室不一樣) */
  work: LeaveDay;
  /** 月薪人員才有 */
  annual: AnnualSource | null;
  comp: CompLedger | null;
  phone: string;
  agents: { id: string; name: string; phone: string | null }[];
  /** 工地主任才有:請假那幾天可以代送施工日誌的現場人員 */
  proxies?: { id: string; name: string }[];
  /** 送出後依序給誰簽 */
  route: string[];
  initialType: LeaveType | null;
}) {
  const router = useRouter();
  const monthly = ctx.payType === "monthly";
  const [type, setType] = useState<LeaveType | null>(initialType);
  const [from, setFrom] = useState(today);
  const [to, setTo] = useState(today);
  const [part, setPart] = useState<LeavePart>("all");
  const [t1, setT1] = useState(hm(work.start));
  const [t2, setT2] = useState(hm(work.start + 2));
  const [otherName, setOtherName] = useState("");
  const [relative, setRelative] = useState<Relative | null>(null);
  const [stop, setStop] = useState<StopReason | null>(null);
  const [reason, setReason] = useState("");
  const [phone, setPhone] = useState(knownPhone);
  const [agentId, setAgentId] = useState("");
  const [agentPhone, setAgentPhone] = useState("");
  const [proxyId, setProxyId] = useState("");
  const [note, setNote] = useState("");
  const [file, setFile] = useState<File | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();

  const proof = type && proofOf(type, ctx.payType);
  const single = from === to && !(type && isCalendarType(type));
  const ready = type !== null && from !== "" && to !== "" && from <= to;
  const span = ready ? leaveSpan({ type, from, to, part, t1, t2 }, ctx, work) : null;

  function pickType(next: LeaveType) {
    setType(next);
    setError(null);
    if (next === "comp" && part === "time") setPart("all");
  }
  function pickAgent(id: string) {
    setAgentId(id);
    setAgentPhone(agents.find((a) => a.id === id)?.phone ?? "");
    // 代理人本來就是現場人員 → 日誌也先選他,不同人再改
    if (!proxyId && proxies?.some((p) => p.id === id)) setProxyId(id);
  }

  function submit() {
    const problem = formProblem(
      {
        type,
        from,
        to,
        part,
        t1,
        t2,
        otherName,
        relative,
        stop,
        reason,
        phone,
        agentId: agentId || null,
        note,
        hasProof: file !== null,
      },
      ctx.payType,
    );
    if (problem) return setError(problem);
    setError(null);
    start(async () => {
      const form = new FormData();
      const values = {
        type: type!,
        from,
        to,
        part: single ? part : "all",
        t1,
        t2,
        otherName: otherName.trim(),
        relative: relative ?? "",
        stop: stop ?? "",
        reason: reason.trim(),
        phone: phone.trim(),
        agentId,
        agentPhone: agentPhone.trim(),
        proxyId,
        note: note.trim(),
      };
      for (const [k, v] of Object.entries(values)) form.set(k, v);
      if (file && proof) {
        const small = await compressPhoto(file);
        if (small.size > MAX_MB * 1024 * 1024) return setError("檔案太大，請用 3 MB 以內的照片或 PDF");
        form.set("file", small);
      }
      const res = await submitLeaveAction(form);
      if (!res.ok) return setError(res.error);
      toast.success("請假單已送出");
      router.push(links.leave(res.id));
    });
  }

  return (
    <div className="lg:grid lg:grid-cols-[minmax(0,1fr)_22rem] lg:items-start lg:gap-10">
      <div className="space-y-6">
        <Choices
          title="請什麼假"
          value={type}
          onChange={pickType}
          options={typesFor(ctx.payType).map((t) => ({ value: t, text: typeLabel(t, ctx.payType), sub: leftOf(t, { annual, comp, today }) }))}
        />
        {!monthly && (
          <p className="text-sm text-muted-foreground">
            {selfPlan ? "要換日子休，到「打卡」那一頁的每月班表改班就好，不用填這張。" : "要換日子休，到「打卡」那一頁標排休就好，不用填這張。"}
          </p>
        )}

        {type === null ? (
          <p className="rounded-lg border border-dashed border-border bg-card px-5 py-10 text-center text-base text-muted-foreground">
            先點上面的假別，再往下填
          </p>
        ) : (
          <>
            {type === "other" && (
              <label className={label}>
                是什麼假
                <input
                  value={otherName}
                  maxLength={OTHER_MAX}
                  placeholder="例如：公假、家庭照顧假、陪產假"
                  onChange={(e) => setOtherName(e.target.value)}
                  className={field}
                />
              </label>
            )}
            {type === "bereavement" && (
              <Choices title="過世的親屬" options={entries(RELATIVE_LABEL)} value={relative} onChange={setRelative} />
            )}
            {type === "unpaid" && <Choices title="留停原因" options={entries(STOP_LABEL)} value={stop} onChange={setStop} />}

            <div className="grid grid-cols-2 gap-3">
              <label className={label}>
                從哪天
                <input
                  type="date"
                  value={from}
                  onChange={(e) => {
                    setFrom(e.target.value);
                    if (to < e.target.value) setTo(e.target.value);
                  }}
                  className={`${field} tabular-nums`}
                />
              </label>
              <label className={label}>
                到哪天
                <input type="date" value={to} min={from} onChange={(e) => setTo(e.target.value)} className={`${field} tabular-nums`} />
              </label>
            </div>
            {single && (
              <Choices
                title="請多久"
                options={entries(PART_LABEL).filter((o) => type !== "comp" || o.value !== "time")}
                value={part}
                onChange={setPart}
              />
            )}
            {single && part === "time" && (
              <div className="grid grid-cols-2 gap-3">
                <label className={label}>
                  幾點開始
                  <input type="time" value={t1} step={1800} onChange={(e) => setT1(e.target.value)} className={`${field} tabular-nums`} />
                </label>
                <label className={label}>
                  幾點結束
                  <input type="time" value={t2} step={1800} onChange={(e) => setT2(e.target.value)} className={`${field} tabular-nums`} />
                </label>
              </div>
            )}

            <label className={label}>
              事由
              <textarea
                rows={2}
                value={reason}
                maxLength={REASON_MAX}
                onChange={(e) => setReason(e.target.value)}
                className="mt-1.5 block w-full resize-y rounded-md border border-border bg-white px-3 py-2.5 text-base outline-none focus-visible:border-accent focus-visible:ring-2 focus-visible:ring-accent/30"
              />
            </label>
            <label className={label}>
              聯絡電話
              <input type="tel" value={phone} maxLength={30} onChange={(e) => setPhone(e.target.value)} className={`${field} tabular-nums`} />
            </label>
            {monthly && (
              <div className="grid gap-3 sm:grid-cols-2">
                <label className={label}>
                  職務代理人
                  <select value={agentId} onChange={(e) => pickAgent(e.target.value)} className={field}>
                    <option value="">選一個人</option>
                    {agents.map((a) => (
                      <option key={a.id} value={a.id}>
                        {a.name}
                      </option>
                    ))}
                  </select>
                </label>
                <label className={label}>
                  代理人電話
                  <input
                    type="tel"
                    value={agentPhone}
                    maxLength={30}
                    onChange={(e) => setAgentPhone(e.target.value)}
                    className={`${field} tabular-nums`}
                  />
                </label>
              </div>
            )}
            {proxies && (
              <label className={label}>
                請假那幾天，施工日誌由誰代送
                <select value={proxyId} onChange={(e) => setProxyId(e.target.value)} className={field}>
                  <option value="">不指定</option>
                  {proxies.map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.name}
                    </option>
                  ))}
                </select>
              </label>
            )}
            {proof && (
              <div className={label}>
                {proof.text}（{proof.must ? "一定要附" : "有的話再附"}）
                <label className="mt-1.5 flex min-h-12 cursor-pointer items-center rounded-md border border-border bg-white px-3 text-base font-normal focus-within:border-accent hover:border-copper">
                  <span className={`min-w-0 break-all ${file ? "text-foreground" : "text-muted-foreground"}`}>
                    {file ? file.name : "拍照或選檔案（照片、PDF）"}
                  </span>
                  <input
                    type="file"
                    accept="image/*,application/pdf"
                    className="sr-only"
                    onChange={(e) => setFile(e.target.files?.[0] ?? null)}
                  />
                </label>
                <p className="mt-1 font-normal text-muted-foreground">只有會計和簽核的人看得到</p>
              </div>
            )}
            <label className={label}>
              備註（可以不填）
              <input value={note} maxLength={NOTE_MAX} onChange={(e) => setNote(e.target.value)} className={field} />
            </label>
          </>
        )}
      </div>

      {type !== null && (
        <aside className="mt-6 rounded-lg border border-border bg-card p-4 lg:sticky lg:top-32 lg:mt-7">
          <div className="text-sm text-muted-foreground">{typeLabel(type, ctx.payType)}</div>
          {span && (
            <div className="text-2xl font-semibold tabular-nums text-primary">
              {span.hours <= 0
                ? "這天不用上班"
                : single && part === "time"
                  ? `${num(span.hours)} 小時`
                  : `${num(span.days)} 天${isCalendarType(type) ? "（含假日）" : ""}`}
            </div>
          )}
          {span && span.hours <= 0 && <p className="mt-1 text-sm text-muted-foreground">本來就放假的日子不用請假。</p>}
          {span && span.hours > 0 && <After type={type} from={from} to={to} days={span.days} annual={annual} comp={comp} ctx={ctx} />}
          {error && <p className="mt-3 text-sm text-destructive">{error}</p>}
          <button
            type="button"
            onClick={submit}
            disabled={pending}
            className="mt-4 block h-14 w-full rounded-md bg-primary text-lg font-semibold text-primary-foreground hover:bg-primary/90 disabled:cursor-not-allowed disabled:opacity-50"
          >
            {pending ? "送出中…" : "送出請假單"}
          </button>
          {route.length > 0 && <p className="mt-3 break-words text-sm text-muted-foreground">送出後：{route.join(" → ")}</p>}
        </aside>
      )}
    </div>
  );
}

/** 假別按鈕下面那一行:特休、補休還剩多少 */
function leftOf(type: LeaveType, s: { annual: AnnualSource | null; comp: CompLedger | null; today: string }): string | undefined {
  if (type === "comp") return `剩 ${num(s.comp?.left ?? 0)} 小時`;
  if (type !== "annual" || !s.annual) return undefined;
  const now = annualLeftAfter([{ date: s.today, days: 0 }], s.annual);
  return now ? `剩 ${num(Math.max(0, now.left))} 天` : undefined;
}

/** 請完這張還剩多少(只有特休、補休) */
function After({
  type,
  from,
  to,
  days,
  annual,
  comp,
  ctx,
}: {
  type: LeaveType;
  from: string;
  to: string;
  days: number;
  annual: AnnualSource | null;
  comp: CompLedger | null;
  ctx: DayContext;
}) {
  let left: number | null = null;
  let unit = "天";
  if (type === "annual" && annual) left = annualLeftAfter(spreadLeave({ type, from, to, days }, ctx), annual)?.left ?? null;
  if (type === "comp") {
    left = (comp ? compUsableOn(comp, from) : 0) - days * 8;
    unit = "小時";
  }
  if (left === null) return null;
  return (
    <p className={`mt-1 text-sm tabular-nums ${left < 0 ? "text-destructive" : "text-muted-foreground"}`}>
      {left < 0 ? `超過 ${num(-left)} ${unit}` : `請完還剩 ${num(left)} ${unit}`}
    </p>
  );
}
