"use client";

import { useId, useState } from "react";
import Link from "next/link";
import { toast } from "sonner";
import { CheckCircle2, FileSpreadsheet, FolderPlus, Loader2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { COMPANIES } from "@/lib/companies";
import { links } from "@/lib/links";
import type { CaseProposal } from "@/lib/ask/tools";
import { importableCount, tenderPayloadFrom, type ParsedTender } from "@/lib/ask/tender-attachment";
import { createCaseAction } from "@/app/(app)/cases/new/actions";

/**
 * AI 問答裡的「建立案件」確認卡（2026-12-13）。
 *
 * AI 只負責把欄位先填好（propose_new_case）；這張卡片是使用者自己看、自己改、自己按。
 * 按下去走的是開新案頁同一支 createCaseAction（同一套權限檢查、同一套自動編號、標單工項一併匯入），
 * 工項來自瀏覽器手上的解析結果，不經過 AI。
 */

type Fields = {
  name: string;
  company: string;
  code: string;
  location: string;
  client: string;
  started_at: string;
  expected_end: string;
  notes: string;
};

function fromProposal(p: CaseProposal): Fields {
  return {
    name: p.name,
    company: p.company ?? "",
    code: p.code ?? "",
    location: p.location ?? "",
    client: p.client ?? "",
    started_at: p.started_at ?? "",
    expected_end: p.expected_end ?? "",
    notes: p.notes ?? "",
  };
}

export function CaseProposalCard({
  proposal,
  tender,
  createdCaseId,
  onCreated,
}: {
  proposal: CaseProposal;
  tender: ParsedTender;
  /** 這份標單已經用某張卡片建過案 → 這張卡片只顯示結果，不能再建一次 */
  createdCaseId: string | null;
  onCreated: (caseId: string) => void;
}) {
  const uid = useId();
  const [f, setF] = useState<Fields>(() => fromProposal(proposal));
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [fieldErrors, setFieldErrors] = useState<Record<string, string[]>>({});
  const count = importableCount(tender);

  const set = (k: keyof Fields) => (e: React.ChangeEvent<HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement>) =>
    setF((prev) => ({ ...prev, [k]: e.target.value }));

  if (createdCaseId) {
    return (
      <div className="mt-3 flex flex-wrap items-center gap-2 rounded-md border border-border border-l-4 border-l-success bg-card px-4 py-3 text-sm">
        <CheckCircle2 className="size-4 shrink-0 text-success" aria-hidden />
        <span>案件已建立，標單工項也匯入了。</span>
        <Link href={links.case(createdCaseId)} className="font-medium text-accent underline underline-offset-2 hover:text-accent-hover">
          打開案件
        </Link>
      </div>
    );
  }

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    if (pending) return;
    if (!f.company) {
      setFieldErrors({ company: ["請選承接公司"] });
      return;
    }
    setPending(true);
    setError(null);
    setFieldErrors({});
    const fd = new FormData();
    for (const [k, v] of Object.entries(f)) fd.set(k, v);
    fd.set("lat", "");
    fd.set("lng", "");
    fd.set("geofence_radius_m", "200");
    fd.set("tenderPayload", tenderPayloadFrom(tender));
    try {
      const res = await createCaseAction(undefined, fd);
      if (res?.caseId && !res.error) {
        toast.success(`「${f.name}」建立好了，匯入 ${count} 項`);
        onCreated(res.caseId);
        return;
      }
      if (res?.caseId) {
        // 案件建了、工項匯入失敗：一樣算建立（不能讓他再建一次），錯誤留在 toast 上
        toast.error(res.error ?? "案件已建立，但工項匯入失敗，請到案件頁重新匯入");
        onCreated(res.caseId);
        return;
      }
      setFieldErrors(res?.fieldErrors ?? {});
      setError(res?.error ?? (res?.fieldErrors ? "有欄位要修正" : "建立失敗，請再試一次"));
    } catch {
      setError("建立失敗（可能是連線中斷），請到案件總覽確認有沒有建好再重試");
    } finally {
      setPending(false);
    }
  }

  const fieldErr = (k: string) => fieldErrors[k]?.[0];
  const selectClass =
    "flex h-11 w-full rounded-md border border-border bg-white px-3 py-2 text-base text-foreground outline-none focus-visible:border-accent focus-visible:ring-2 focus-visible:ring-accent/30 md:text-sm";

  return (
    <form onSubmit={submit} className="mt-3 rounded-md border border-border border-t-2 border-t-copper bg-background p-4">
      <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
        <p className="flex items-center gap-2 font-semibold text-primary">
          <FolderPlus className="size-4 text-copper" aria-hidden />
          建立案件（按下去才會建）
        </p>
        <span className="flex items-center gap-1.5 text-xs text-muted-foreground">
          <FileSpreadsheet className="size-3.5" aria-hidden />
          {tender.fileName} · 將匯入 {count} 項
        </span>
      </div>

      <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
        <div className="space-y-1.5 md:col-span-2">
          <Label htmlFor={`${uid}-name`}>案件名稱 *</Label>
          <Input id={`${uid}-name`} value={f.name} onChange={set("name")} required maxLength={200} />
          {fieldErr("name") && <p className="text-xs text-destructive">{fieldErr("name")}</p>}
        </div>
        <div className="space-y-1.5 md:col-span-2">
          <Label htmlFor={`${uid}-company`}>承接公司 *</Label>
          <select id={`${uid}-company`} value={f.company} onChange={set("company")} className={selectClass}>
            <option value="" disabled>
              選一家
            </option>
            {COMPANIES.map((c) => (
              <option key={c} value={c}>
                {c}
              </option>
            ))}
          </select>
          {fieldErr("company") && <p className="text-xs text-destructive">{fieldErr("company")}</p>}
        </div>
        <div className="space-y-1.5">
          <Label htmlFor={`${uid}-code`}>案件編號</Label>
          <Input id={`${uid}-code`} value={f.code} onChange={set("code")} maxLength={60} placeholder="空白＝自動編號" />
          {fieldErr("code") && <p className="text-xs text-destructive">{fieldErr("code")}</p>}
        </div>
        <div className="space-y-1.5">
          <Label htmlFor={`${uid}-client`}>業主／發包單位</Label>
          <Input id={`${uid}-client`} value={f.client} onChange={set("client")} maxLength={120} />
        </div>
        <div className="space-y-1.5 md:col-span-2">
          <Label htmlFor={`${uid}-location`}>施工地點</Label>
          <Input id={`${uid}-location`} value={f.location} onChange={set("location")} maxLength={200} />
        </div>
        <div className="space-y-1.5">
          <Label htmlFor={`${uid}-start`}>開工日期</Label>
          <Input id={`${uid}-start`} type="date" value={f.started_at} onChange={set("started_at")} />
        </div>
        <div className="space-y-1.5">
          <Label htmlFor={`${uid}-end`}>預計完工日期</Label>
          <Input id={`${uid}-end`} type="date" value={f.expected_end} onChange={set("expected_end")} />
          {fieldErr("expected_end") && <p className="text-xs text-destructive">{fieldErr("expected_end")}</p>}
        </div>
        {f.notes && (
          <div className="space-y-1.5 md:col-span-2">
            <Label htmlFor={`${uid}-notes`}>備註</Label>
            <Input id={`${uid}-notes`} value={f.notes} onChange={set("notes")} maxLength={2000} />
          </div>
        )}
      </div>

      {error && <p className="mt-3 text-sm text-danger-strong">{error}</p>}

      <div className="mt-4 flex flex-wrap items-center justify-between gap-2 border-t border-divider pt-3">
        <span className="text-xs text-muted-foreground">座標、工項細節建好後到案件頁再調。</span>
        <Button type="submit" disabled={pending || !f.name.trim()} className="min-h-11">
          {pending ? <Loader2 className="size-4 animate-spin" aria-hidden /> : <FolderPlus className="size-4" aria-hidden />}
          {pending ? "建立中…" : "建立案件"}
        </Button>
      </div>
    </form>
  );
}
