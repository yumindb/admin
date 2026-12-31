import { createServiceClient } from "@/lib/supabase/server";
import type { AskRunResult, HistoryTurn } from "./run";
import { taipeiToday } from "./prompt";

/**
 * ask_turns 的讀寫（migration-2.51）。
 *
 * 寫入只在這裡、用 service role（表上沒有寫入 policy）。
 * 讀「自己的紀錄」的頁面用登入者自己的 client（RLS：本人可讀）。
 */

/** 每串對話最多幾題（超過請開新對話） */
export const MAX_TURNS_PER_THREAD = 8;
/** 帶進 AI 的歷史題數 */
export const HISTORY_TURNS = 6;
/** 一題跑超過這麼久還是 running，就當它已經中斷（不再擋同一個人的下一題） */
const STALE_RUNNING_MS = 6 * 60_000;

export class AskTableMissingError extends Error {
  constructor() {
    super("AI 問答的資料表還沒建立（migration-2.51 還沒跑）");
  }
}

function isMissingTable(error: { code?: string; message?: string } | null): boolean {
  if (!error) return false;
  return (
    error.code === "PGRST205" ||
    error.code === "42P01" ||
    /Could not find the table/i.test(error.message ?? "")
  );
}

export type AskBudget = { monthlyUsd: number; cycleDay: number };
export const DEFAULT_BUDGET: AskBudget = { monthlyUsd: 30, cycleDay: 1 };

export function parseBudget(value: unknown): AskBudget {
  const v = (value ?? {}) as { monthly_usd?: unknown; cycle_day?: unknown };
  const monthly = Number(v.monthly_usd);
  const day = Number(v.cycle_day);
  return {
    monthlyUsd: Number.isFinite(monthly) && monthly >= 0 ? monthly : DEFAULT_BUDGET.monthlyUsd,
    cycleDay: Number.isInteger(day) && day >= 1 && day <= 28 ? day : DEFAULT_BUDGET.cycleDay,
  };
}

/** 這個預算週期從哪天開始（台北日期，ISO timestamptz 字串） */
export function cycleStart(cycleDay: number, now: Date = new Date()): string {
  const [y, m, d] = taipeiToday(now).iso.split("-").map(Number);
  let year = y;
  let month = m;
  if (d < cycleDay) {
    month -= 1;
    if (month === 0) {
      month = 12;
      year -= 1;
    }
  }
  const mm = String(month).padStart(2, "0");
  const dd = String(cycleDay).padStart(2, "0");
  return `${year}-${mm}-${dd}T00:00:00+08:00`;
}

export async function loadBudget(): Promise<AskBudget> {
  const svc = createServiceClient();
  const { data, error } = await svc.from("app_settings").select("value").eq("key", "ask.budget").maybeSingle();
  if (error || !data) return DEFAULT_BUDGET;
  return parseBudget(data.value);
}

/** 這個週期已經花了多少（US$） */
export async function spentThisCycle(budget: AskBudget, now: Date = new Date()): Promise<number> {
  const svc = createServiceClient();
  const since = cycleStart(budget.cycleDay, now);
  let total = 0;
  for (let from = 0; ; from += 1000) {
    const { data, error } = await svc
      .from("ask_turns")
      .select("cost_usd")
      .gte("created_at", since)
      .order("created_at", { ascending: true })
      .range(from, from + 999);
    if (error) {
      if (isMissingTable(error)) throw new AskTableMissingError();
      throw new Error(`讀 AI 花費失敗：${error.message}`);
    }
    for (const r of data ?? []) total += Number(r.cost_usd) || 0;
    if (!data || data.length < 1000) break;
  }
  return Math.round(total * 10_000) / 10_000;
}

/** 這個人有沒有一題還在跑 */
export async function hasRunningTurn(userId: string): Promise<boolean> {
  const svc = createServiceClient();
  const since = new Date(Date.now() - STALE_RUNNING_MS).toISOString();
  const { count, error } = await svc
    .from("ask_turns")
    .select("id", { count: "exact", head: true })
    .eq("user_id", userId)
    .eq("status", "running")
    .gte("created_at", since);
  if (error) {
    if (isMissingTable(error)) throw new AskTableMissingError();
    throw new Error(`讀 AI 紀錄失敗：${error.message}`);
  }
  return (count ?? 0) > 0;
}

/** 同一串對話之前的問答（給 AI 當上下文）＋這串已經問了幾題 */
export async function loadThread(
  threadId: string,
  userId: string,
): Promise<{ history: HistoryTurn[]; count: number }> {
  const svc = createServiceClient();
  const { data, error } = await svc
    .from("ask_turns")
    .select("question, answer, status")
    .eq("thread_id", threadId)
    .eq("user_id", userId)
    .order("created_at", { ascending: true })
    .limit(50);
  if (error) {
    if (isMissingTable(error)) throw new AskTableMissingError();
    throw new Error(`讀 AI 紀錄失敗：${error.message}`);
  }
  const rows = data ?? [];
  const done = rows.filter((r) => r.status === "done" && r.answer);
  return {
    history: done.slice(-HISTORY_TURNS).map((r) => ({ question: r.question, answer: r.answer as string })),
    count: rows.length,
  };
}

export async function insertTurn(row: {
  threadId: string;
  userId: string;
  question: string;
}): Promise<string> {
  const svc = createServiceClient();
  const { data, error } = await svc
    .from("ask_turns")
    .insert({ thread_id: row.threadId, user_id: row.userId, question: row.question })
    .select("id")
    .single();
  if (error) {
    if (isMissingTable(error)) throw new AskTableMissingError();
    throw new Error(`寫入 AI 紀錄失敗：${error.message}`);
  }
  return data.id as string;
}

export async function finishTurn(
  turnId: string,
  result: Partial<Omit<AskRunResult, "status">> & { status: "done" | "refused" | "error" | "interrupted" },
): Promise<void> {
  const svc = createServiceClient();
  const { error } = await svc
    .from("ask_turns")
    .update({
      status: result.status,
      answer: result.answer ?? null,
      steps: result.steps ?? [],
      model: result.model ?? null,
      input_tokens: result.usage?.inputTokens ?? 0,
      output_tokens: result.usage?.outputTokens ?? 0,
      cache_read_tokens: result.usage?.cacheReadTokens ?? 0,
      cache_write_tokens: result.usage?.cacheWriteTokens ?? 0,
      cost_usd: result.usage?.costUsd ?? 0,
      error: result.error ?? null,
      finished_at: new Date().toISOString(),
    })
    .eq("id", turnId);
  if (error) console.error(`[ask] 更新紀錄 ${turnId} 失敗：${error.message}`);
}

/** 👍👎：只能改自己的那一題 */
export async function setFeedback(turnId: string, userId: string, feedback: 1 | -1 | null): Promise<boolean> {
  const svc = createServiceClient();
  const { data, error } = await svc
    .from("ask_turns")
    .update({ feedback })
    .eq("id", turnId)
    .eq("user_id", userId)
    .select("id");
  if (error) return false;
  return (data ?? []).length === 1;
}
