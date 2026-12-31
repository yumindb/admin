"use client";

import { Fragment, useEffect, useRef, useState } from "react";
import Link from "next/link";
import { toast } from "sonner";
import {
  Check,
  FileSpreadsheet,
  Loader2,
  Paperclip,
  RotateCcw,
  Send,
  Sparkles,
  ThumbsDown,
  ThumbsUp,
  TriangleAlert,
  X,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { parseAnswer, type Inline } from "@/lib/ask/markdown";
import type { CaseProposal } from "@/lib/ask/tools";
import type { ActionCard } from "@/lib/ask/action-card-types";
import { importableCount, summarizeTender, type ParsedTender } from "@/lib/ask/tender-attachment";
import { setAskFeedbackAction } from "./actions";
import { CaseProposalCard } from "./case-proposal-card";
import { ActionCardView } from "./action-cards";

type Step = { id: string; label: string; summary?: string; isError?: boolean; done: boolean };
/** 附在輸入框上的標單（瀏覽器端解析好的） */
type Attachment = { id: string; tender: ParsedTender };
type Turn = {
  key: string;
  question: string;
  answer: string;
  steps: Step[];
  status: "running" | "done" | "refused" | "error";
  error?: string;
  turnId?: string;
  feedback?: 1 | -1 | null;
  /** 這一題附的標單 */
  attachment?: Attachment;
  /** AI 放的建案確認卡（最新一張） */
  proposal?: CaseProposal;
  /** AI 放的其他確認卡（退回日誌、假單、改案件…），照順序 */
  cards?: ActionCard[];
};

const MAX_TENDER_BYTES = 10 * 1024 * 1024;
const DEFAULT_TENDER_QUESTION = "幫我用這份標單開新案";

const MAX_TURNS = 8;

function newThreadId(): string {
  return crypto.randomUUID();
}

function InlineText({ parts }: { parts: Inline[] }) {
  return (
    <>
      {parts.map((p, i) => {
        if (p.type === "bold") return <strong key={i} className="font-semibold text-foreground">{p.text}</strong>;
        if (p.type === "code") return <code key={i} className="rounded bg-muted px-1 text-[0.9em]">{p.text}</code>;
        if (p.type === "link")
          return (
            <Link key={i} href={p.href} className="font-medium text-accent underline underline-offset-2 hover:text-accent-hover">
              {p.text}
            </Link>
          );
        return <Fragment key={i}>{p.text}</Fragment>;
      })}
    </>
  );
}

function AnswerText({ text }: { text: string }) {
  const blocks = parseAnswer(text);
  return (
    <div className="space-y-3 text-base leading-relaxed text-foreground">
      {blocks.map((b, i) => {
        if (b.type === "h")
          return (
            <p key={i} className="font-semibold text-primary">
              <InlineText parts={b.inline} />
            </p>
          );
        if (b.type === "p")
          return (
            <p key={i} className="whitespace-pre-line">
              <InlineText parts={b.inline} />
            </p>
          );
        if (b.type === "ul" || b.type === "ol") {
          const Tag = b.type === "ul" ? "ul" : "ol";
          return (
            <Tag key={i} className={`space-y-1 pl-5 ${b.type === "ul" ? "list-disc" : "list-decimal"} marker:text-copper`}>
              {b.items.map((it, j) => (
                <li key={j}>
                  <InlineText parts={it} />
                </li>
              ))}
            </Tag>
          );
        }
        return (
          <div key={i} className="overflow-x-auto rounded-md border border-border">
            <table className="w-full border-collapse text-sm">
              <thead className="bg-surface">
                <tr>
                  {b.head.map((c, j) => (
                    <th key={j} className="whitespace-nowrap border-b border-border px-3 py-2 text-left font-semibold text-primary">
                      <InlineText parts={c} />
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {b.rows.map((r, j) => (
                  <tr key={j} className="border-b border-divider last:border-0">
                    {r.map((c, k) => (
                      <td key={k} className="px-3 py-2 align-top">
                        <InlineText parts={c} />
                      </td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        );
      })}
    </div>
  );
}

export function AskChat({
  enabled,
  suggestions,
  budgetUsd,
  spentUsd,
  canCreateCase,
}: {
  enabled: boolean;
  suggestions: string[];
  budgetUsd: number;
  spentUsd: number;
  /** 能開新案（辦公室助理、核定人）才有迴紋針 */
  canCreateCase: boolean;
}) {
  const [threadId, setThreadId] = useState<string>(() => newThreadId());
  const [turns, setTurns] = useState<Turn[]>([]);
  const [input, setInput] = useState("");
  const [busy, setBusy] = useState(false);
  const [spent, setSpent] = useState(spentUsd);
  const [attachment, setAttachment] = useState<Attachment | null>(null);
  const [reading, setReading] = useState(false);
  /** 標單 id → 用它建好的案件 id（同一份標單只能建一次，舊的確認卡也跟著變成「已建立」） */
  const [created, setCreated] = useState<Record<string, string>>({});
  const bottomRef = useRef<HTMLDivElement>(null);
  const fileRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    bottomRef.current?.scrollIntoView({ behavior: "smooth", block: "end" });
  }, [turns]);

  const patch = (key: string, fn: (t: Turn) => Turn) =>
    setTurns((prev) => prev.map((t) => (t.key === key ? fn(t) : t)));

  async function onFile(file: File | null) {
    if (fileRef.current) fileRef.current.value = "";
    if (!file) return;
    if (!/\.xlsx?$/i.test(file.name)) {
      toast.error("只能附 Excel 標單（.xlsx 或 .xls）");
      return;
    }
    if (file.size > MAX_TENDER_BYTES) {
      toast.error("檔案太大（超過 10MB），請改到「開新案」頁匯入");
      return;
    }
    setReading(true);
    try {
      // parser 會把 xlsx 套件拉進來，要用到才載入，不拖慢 AI 問答頁
      const { parseTenderArrayBuffer } = await import("@/lib/tender-parser");
      const r = parseTenderArrayBuffer(await file.arrayBuffer());
      const tender: ParsedTender = {
        tree: r.tree,
        header: r.header,
        stats: r.stats,
        warnings: r.warnings,
        sheetName: r.sheetName,
        format: r.format,
        fileName: file.name,
      };
      if (importableCount(tender) === 0) {
        toast.error("這份檔案讀不到任何工項，可能不是標單格式");
        return;
      }
      setAttachment({ id: crypto.randomUUID(), tender });
    } catch (err) {
      toast.error(`讀不了這份檔案：${(err as Error).message}`);
    } finally {
      setReading(false);
    }
  }

  async function ask(question: string) {
    const att = attachment && !created[attachment.id] ? attachment : null;
    const q = question.trim() || (att ? DEFAULT_TENDER_QUESTION : "");
    if (!q || busy || !enabled) return;
    if (turns.length >= MAX_TURNS) {
      toast.warning(`一串對話最多問 ${MAX_TURNS} 題，請按「新對話」`);
      return;
    }
    const key = `${Date.now()}`;
    setTurns((prev) => [
      ...prev,
      { key, question: q, answer: "", steps: [], status: "running", attachment: att ?? undefined },
    ]);
    setInput("");
    setBusy(true);
    try {
      const res = await fetch("/api/ask", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          question: q,
          threadId,
          ...(att ? { attachment: summarizeTender(att.tender) } : {}),
        }),
      });
      if (!res.ok || !res.body) {
        const data = (await res.json().catch(() => null)) as { error?: string } | null;
        const msg = data?.error ?? "AI 問答暫時無法使用";
        patch(key, (t) => ({ ...t, status: "error", error: msg }));
        toast.error(msg);
        return;
      }
      const reader = res.body.getReader();
      const decoder = new TextDecoder();
      let buf = "";
      for (;;) {
        const { value, done } = await reader.read();
        if (done) break;
        buf += decoder.decode(value, { stream: true });
        let nl: number;
        while ((nl = buf.indexOf("\n")) >= 0) {
          const line = buf.slice(0, nl).trim();
          buf = buf.slice(nl + 1);
          if (!line) continue;
          let ev: Record<string, unknown>;
          try {
            ev = JSON.parse(line);
          } catch {
            continue;
          }
          switch (ev.type) {
            case "turn":
              patch(key, (t) => ({ ...t, turnId: ev.turnId as string }));
              break;
            case "step_start":
              patch(key, (t) => ({
                ...t,
                steps: [...t.steps, { id: ev.id as string, label: ev.label as string, done: false }],
              }));
              break;
            case "step_end":
              patch(key, (t) => ({
                ...t,
                steps: t.steps.map((s) =>
                  s.id === ev.id
                    ? { ...s, done: true, summary: ev.summary as string, isError: ev.isError as boolean }
                    : s,
                ),
              }));
              break;
            case "text":
              patch(key, (t) => ({ ...t, answer: t.answer + (ev.delta as string) }));
              break;
            case "proposal":
              patch(key, (t) => (t.attachment ? { ...t, proposal: ev.proposal as CaseProposal } : t));
              break;
            case "card":
              patch(key, (t) => ({ ...t, cards: [...(t.cards ?? []), ev.card as ActionCard] }));
              break;
            case "done":
              patch(key, (t) => ({
                ...t,
                answer: (ev.answer as string) || t.answer,
                status: ev.status === "refused" ? "refused" : ev.status === "error" ? "error" : "done",
              }));
              setSpent((s) => Math.round((s + Number(ev.costUsd ?? 0)) * 10000) / 10000);
              break;
            case "error":
              patch(key, (t) => ({ ...t, status: "error", error: ev.message as string }));
              toast.error(ev.message as string);
              break;
          }
        }
      }
      patch(key, (t) => (t.status === "running" ? { ...t, status: "error", error: "連線中斷了，請再問一次" } : t));
    } catch {
      patch(key, (t) => ({ ...t, status: "error", error: "連線中斷了，請再問一次" }));
      toast.error("連線中斷了，請再問一次");
    } finally {
      setBusy(false);
    }
  }

  async function feedback(turn: Turn, value: 1 | -1) {
    if (!turn.turnId) return;
    const next = turn.feedback === value ? null : value;
    patch(turn.key, (t) => ({ ...t, feedback: next }));
    const r = await setAskFeedbackAction(turn.turnId, next);
    if (!r.ok) {
      patch(turn.key, (t) => ({ ...t, feedback: turn.feedback ?? null }));
      toast.error(r.error);
    }
  }

  function resetThread() {
    if (busy) return;
    setTurns([]);
    setAttachment(null);
    setThreadId(newThreadId());
  }

  function markCreated(attachmentId: string, caseId: string) {
    setCreated((prev) => ({ ...prev, [attachmentId]: caseId }));
    setAttachment((cur) => (cur?.id === attachmentId ? null : cur));
  }

  const budgetPct = budgetUsd > 0 ? Math.min(100, Math.round((spent / budgetUsd) * 100)) : 0;

  return (
    <div className="flex flex-col gap-4">
      {turns.length === 0 ? (
        <div className="rounded-lg border border-border bg-card p-5">
          <p className="mb-3 flex items-center gap-2 text-sm font-medium text-muted-foreground">
            <Sparkles className="size-4 text-copper" aria-hidden />
            可以這樣問
          </p>
          <div className="flex flex-wrap gap-2">
            {suggestions.map((s) => (
              <button
                key={s}
                type="button"
                disabled={!enabled || busy}
                onClick={() => ask(s)}
                className="min-h-11 rounded-md border border-border bg-background px-3 py-2 text-left text-sm text-foreground transition-colors hover:border-copper hover:bg-copper-soft disabled:opacity-50"
              >
                {s}
              </button>
            ))}
          </div>
        </div>
      ) : (
        <div className="flex flex-col gap-5">
          {turns.map((t) => (
            <div key={t.key} className="flex flex-col gap-2">
              <div className="self-end rounded-md bg-primary px-4 py-2.5 text-base text-primary-foreground md:max-w-[80%]">
                {t.attachment && (
                  <span className="mb-1 flex items-center gap-1.5 text-xs opacity-80">
                    <FileSpreadsheet className="size-3.5" aria-hidden />
                    {t.attachment.tender.fileName}
                  </span>
                )}
                {t.question}
              </div>
              <div className="rounded-lg border border-border bg-card p-4">
                {t.steps.length > 0 && (
                  <ul className="mb-3 space-y-1 border-b border-divider pb-3 text-sm text-muted-foreground">
                    {t.steps.map((s) => (
                      <li key={s.id} className="flex items-start gap-2">
                        {!s.done ? (
                          <Loader2 className="mt-0.5 size-4 shrink-0 animate-spin text-copper" aria-hidden />
                        ) : s.isError ? (
                          <TriangleAlert className="mt-0.5 size-4 shrink-0 text-warning" aria-hidden />
                        ) : (
                          <Check className="mt-0.5 size-4 shrink-0 text-success" aria-hidden />
                        )}
                        <span>{s.done && s.summary ? s.summary : `正在${s.label}…`}</span>
                      </li>
                    ))}
                  </ul>
                )}
                {t.answer ? (
                  <AnswerText text={t.answer} />
                ) : t.status === "running" ? (
                  <p className="flex items-center gap-2 text-sm text-muted-foreground">
                    <Loader2 className="size-4 animate-spin text-copper" aria-hidden />
                    {t.steps.length === 0 ? "想一下要查什麼…" : "整理答案中…"}
                  </p>
                ) : null}
                {t.proposal && t.attachment && (
                  <CaseProposalCard
                    key={JSON.stringify(t.proposal)}
                    proposal={t.proposal}
                    tender={t.attachment.tender}
                    createdCaseId={created[t.attachment.id] ?? null}
                    onCreated={(caseId) => markCreated(t.attachment!.id, caseId)}
                  />
                )}
                {t.cards?.map((c) => <ActionCardView key={c.id} card={c} />)}
                {t.status === "error" && (
                  <p className="mt-2 flex items-start gap-2 text-sm text-danger-strong">
                    <TriangleAlert className="mt-0.5 size-4 shrink-0" aria-hidden />
                    {t.error ?? "發生錯誤"}
                  </p>
                )}
                {(t.status === "done" || t.status === "refused") && (
                  <div className="mt-3 flex items-center justify-between gap-2 border-t border-divider pt-2">
                    <span className="text-xs text-muted-foreground">AI 產生，重要的數字請到頁面核對</span>
                    <div className="flex items-center gap-1">
                      <button
                        type="button"
                        aria-label="答得好"
                        aria-pressed={t.feedback === 1}
                        onClick={() => feedback(t, 1)}
                        className={`flex size-11 items-center justify-center rounded-md hover:bg-surface ${t.feedback === 1 ? "text-success" : "text-muted-foreground"}`}
                      >
                        <ThumbsUp className="size-4" aria-hidden />
                      </button>
                      <button
                        type="button"
                        aria-label="答得不好"
                        aria-pressed={t.feedback === -1}
                        onClick={() => feedback(t, -1)}
                        className={`flex size-11 items-center justify-center rounded-md hover:bg-surface ${t.feedback === -1 ? "text-danger-strong" : "text-muted-foreground"}`}
                      >
                        <ThumbsDown className="size-4" aria-hidden />
                      </button>
                    </div>
                  </div>
                )}
              </div>
            </div>
          ))}
        </div>
      )}

      <div ref={bottomRef} />

      <form
        onSubmit={(e) => {
          e.preventDefault();
          void ask(input);
        }}
        className="sticky bottom-20 z-10 flex flex-col gap-2 rounded-lg border border-border bg-card p-3 shadow-sm md:bottom-4"
      >
        {(attachment || reading) && (
          <div className="flex items-center gap-2 self-start rounded-md border border-border bg-surface px-3 py-1.5 text-sm">
            {reading ? (
              <>
                <Loader2 className="size-4 animate-spin text-copper" aria-hidden />
                讀取標單中…
              </>
            ) : attachment ? (
              <>
                <FileSpreadsheet className="size-4 shrink-0 text-copper" aria-hidden />
                <span className="max-w-[16rem] truncate">{attachment.tender.fileName}</span>
                <span className="text-xs text-muted-foreground">{importableCount(attachment.tender)} 項</span>
                <button
                  type="button"
                  aria-label="拿掉這份標單"
                  onClick={() => setAttachment(null)}
                  disabled={busy}
                  className="-mr-1 flex size-8 items-center justify-center rounded-md text-muted-foreground hover:bg-background hover:text-foreground"
                >
                  <X className="size-4" aria-hidden />
                </button>
              </>
            ) : null}
          </div>
        )}
        <textarea
          value={input}
          onChange={(e) => setInput(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
              e.preventDefault();
              void ask(input);
            }
          }}
          rows={2}
          maxLength={1000}
          disabled={!enabled || busy}
          placeholder={
            !enabled
              ? "還不能用"
              : attachment
                ? "要怎麼處理這份標單？直接按「問」＝幫我開新案"
                : "想問什麼？例如：許公館這禮拜做了什麼？"
          }
          className="w-full resize-none rounded-md border border-input bg-background px-3 py-2 text-base outline-none focus-visible:border-ring disabled:opacity-60"
        />
        <div className="flex items-center justify-between gap-2">
          <div className="flex flex-wrap items-center gap-2">
            {canCreateCase && (
              <>
                <input
                  ref={fileRef}
                  type="file"
                  accept=".xlsx,.xls,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet,application/vnd.ms-excel"
                  className="hidden"
                  onChange={(e) => void onFile(e.target.files?.[0] ?? null)}
                />
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  onClick={() => fileRef.current?.click()}
                  disabled={!enabled || busy || reading}
                  className="min-h-11"
                  title="附上標單（.xlsx），AI 幫你開新案"
                >
                  <Paperclip className="size-4" aria-hidden />
                  標單
                </Button>
              </>
            )}
            {turns.length > 0 && (
              <Button type="button" variant="outline" size="sm" onClick={resetThread} disabled={busy} className="min-h-11">
                <RotateCcw className="size-4" aria-hidden />
                新對話
              </Button>
            )}
            <span className="text-xs text-muted-foreground" title="這個月 AI 問答的花費 ／ 每月預算">
              本月 US${spent.toFixed(2)} ／ {budgetUsd}（{budgetPct}%）
            </span>
          </div>
          <Button
            type="submit"
            disabled={!enabled || busy || reading || (!input.trim() && !attachment)}
            className="min-h-11"
          >
            {busy ? <Loader2 className="size-4 animate-spin" aria-hidden /> : <Send className="size-4" aria-hidden />}
            問
          </Button>
        </div>
      </form>
    </div>
  );
}
