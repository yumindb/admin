"use client";

/* 薪制(月薪 / 日薪 + 生效日;append-only,調薪就是再加一筆) */

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import { Check } from "lucide-react";
import { savePayProfileAction } from "@/app/(app)/payroll/actions";
import { Modal } from "@/components/payroll/modal";
import { NoticeText } from "@/components/notice-text";
import { NextStepHint } from "@/components/next-step-hint";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  AMOUNT_UNIT_LABEL,
  EMPLOYMENT_TYPE_LABEL,
  describePayProfile,
  formatNTD,
  payProfileOn,
  sortPayProfilesDesc,
  type EmploymentType,
  type PayProfile,
} from "@/lib/payroll/pay-profiles";

/** 台灣今天的 YYYY-MM-DD(client 端;薪制「目前生效」與生效日預設值用) */
export function todayTaipei(): string {
  return new Date().toLocaleDateString("en-CA", { timeZone: "Asia/Taipei" });
}

/** 目前薪制一句話;未來才生效的寫「某日起」,都沒有就是「未設定」 */
export function PaySummary({
  history,
  compact = false,
}: {
  history: PayProfile[];
  compact?: boolean;
}) {
  const today = todayTaipei();
  const current = payProfileOn(history, today);
  if (current) {
    return (
      <span className="text-foreground">
        {compact
          ? `${EMPLOYMENT_TYPE_LABEL[current.employment_type]} ${formatNTD(current.amount)}`
          : describePayProfile(current)}
      </span>
    );
  }
  const upcoming = sortPayProfilesDesc(history).filter(
    (p) => p.effective_from > today,
  );
  if (upcoming.length > 0) {
    const next = upcoming[upcoming.length - 1];
    return (
      <span className="text-muted-foreground">
        {next.effective_from} 起 {EMPLOYMENT_TYPE_LABEL[next.employment_type]}{" "}
        {formatNTD(next.amount)}
      </span>
    );
  }
  return (
    <span className="inline-flex rounded-full border border-warning-line bg-warning-soft px-2 py-0.5 text-xs text-warning-strong">
      未設定
    </span>
  );
}

/** 設定 / 調整某個人的薪制。人員管理用。 */
export function PayModal({
  person,
  history: rows,
  onClose,
}: {
  person: { id: string; full_name: string };
  history: PayProfile[];
  onClose: () => void;
}) {
  const router = useRouter();
  const today = todayTaipei();
  const history = sortPayProfilesDesc(rows);
  const current = payProfileOn(rows, today);

  const [employmentType, setEmploymentType] = useState<EmploymentType>(
    current?.employment_type ?? "daily",
  );
  const [amount, setAmount] = useState<string>(current ? String(current.amount) : "");
  const [effectiveFrom, setEffectiveFrom] = useState<string>(today);
  const [note, setNote] = useState("");
  /** 存好之後給本人的通知文字;有的話先停在這裡讓人複製 */
  const [notice, setNotice] = useState<string | null>(null);
  const [fieldErrors, setFieldErrors] = useState<Record<string, string[]> | undefined>();
  const [isPending, startTransition] = useTransition();

  function save() {
    const n = Number(amount);
    startTransition(async () => {
      const res = await savePayProfileAction({
        userId: person.id,
        employmentType,
        amount: Number.isFinite(n) ? n : -1,
        effectiveFrom,
        note,
      });
      if (res.ok) {
        toast.success(`已設定「${person.full_name}」的薪制`);
        router.refresh();
        if (res.notice) setNotice(res.notice);
        else onClose();
      } else {
        setFieldErrors(res.fieldErrors);
        toast.error(res.error);
      }
    });
  }

  if (notice) {
    return (
      <Modal
        wide
        title={`${person.full_name}的薪水已調整`}
        onClose={onClose}
        footer={
          <Button type="button" onClick={onClose} className="ml-auto">
            好了
          </Button>
        }
      >
        <NoticeText label="傳給本人（私訊）" text={notice} />
        <p className="mt-3 text-sm text-muted-foreground">有帳號的人，系統已經送一則消息給他。</p>
      </Modal>
    );
  }

  return (
    <Modal
      title={`薪制設定：${person.full_name}`}
      onClose={onClose}
      wide
      footer={
        <div className="ml-auto flex items-center gap-2">
          <Button type="button" variant="outline" onClick={onClose}>
            取消
          </Button>
          <Button
            type="button"
            onClick={save}
            disabled={isPending || amount.trim() === "" || effectiveFrom.length !== 10}
          >
            {isPending ? "儲存中…" : "儲存"}
          </Button>
        </div>
      }
    >
      <div className="space-y-4">
        <div className="rounded-md border border-border bg-background/40 px-3 py-2 text-sm">
          目前生效：
          {current ? (
            <span className="font-medium text-foreground">
              {describePayProfile(current)}（{current.effective_from} 起）
            </span>
          ) : (
            <span className="text-muted-foreground">還沒設定</span>
          )}
        </div>

        <div>
          <Label>雇用類型</Label>
          <div className="mt-2 grid grid-cols-2 gap-2">
            {(["monthly", "daily"] as const).map((t) => {
              const active = employmentType === t;
              return (
                <button
                  key={t}
                  type="button"
                  onClick={() => setEmploymentType(t)}
                  className={`flex items-center justify-between rounded-md border p-3 text-left text-sm transition-colors ${
                    active
                      ? "border-accent bg-background font-medium text-foreground"
                      : "border-border bg-white text-foreground hover:border-accent/50"
                  }`}
                >
                  {EMPLOYMENT_TYPE_LABEL[t]}
                  {active && <Check className="size-3.5 text-accent" />}
                </button>
              );
            })}
          </div>
        </div>

        <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
          <div>
            <Label htmlFor="pay-amount">
              {employmentType === "monthly" ? "月薪" : "日薪"}
            </Label>
            <div className="mt-1 flex items-center gap-2">
              <Input
                id="pay-amount"
                type="number"
                inputMode="numeric"
                min={0}
                step={1}
                value={amount}
                onChange={(e) => setAmount(e.target.value)}
                placeholder={employmentType === "monthly" ? "例:36000" : "例:1800"}
                className={fieldErrors?.amount ? "border-danger-line" : ""}
              />
              <span className="shrink-0 text-sm text-muted-foreground">
                {AMOUNT_UNIT_LABEL[employmentType]}
              </span>
            </div>
            <FieldError msg={fieldErrors?.amount?.[0]} />
          </div>
          <div>
            <Label htmlFor="pay-effective">生效日</Label>
            <Input
              id="pay-effective"
              type="date"
              value={effectiveFrom}
              onChange={(e) => setEffectiveFrom(e.target.value)}
              className={`mt-1 ${fieldErrors?.effectiveFrom ? "border-danger-line" : ""}`}
            />
            <FieldError msg={fieldErrors?.effectiveFrom?.[0]} />
          </div>
        </div>

        <div>
          <Label htmlFor="pay-note">備註（選填）</Label>
          <Input
            id="pay-note"
            value={note}
            maxLength={200}
            onChange={(e) => setNote(e.target.value)}
            placeholder="例：年度調薪、轉正職"
            className="mt-1"
          />
        </div>

        <NextStepHint tone="muted">
          調薪不會改掉舊的，是「從生效日起用新的」— 算以前月份的薪水時仍用當時的金額。
          填錯了就用同一個生效日再填一次，新的會蓋掉舊的。
        </NextStepHint>

        {history.length > 0 && (
          <div>
            <div className="mb-1.5 text-xs font-medium text-muted-foreground">歷史紀錄</div>
            <div className="max-h-40 divide-y divide-divider overflow-y-auto rounded-md border border-border bg-white text-sm">
              {history.map((p) => (
                <div key={p.id} className="flex flex-wrap items-baseline gap-x-3 px-3 py-1.5">
                  <span className="font-mono text-xs text-muted-foreground">{p.effective_from}</span>
                  <span className={p.id === current?.id ? "font-medium text-foreground" : "text-muted-foreground"}>
                    {describePayProfile(p)}
                  </span>
                  {p.note && <span className="text-xs text-muted-foreground">{p.note}</span>}
                  {p.id === current?.id && (
                    <span className="rounded-full border border-success-line bg-success-soft px-1.5 text-[11px] text-success">
                      目前
                    </span>
                  )}
                </div>
              ))}
            </div>
          </div>
        )}
      </div>
    </Modal>
  );
}

function FieldError({ msg }: { msg?: string }) {
  if (!msg) return null;
  return <p className="mt-1 text-xs text-destructive">{msg}</p>;
}
