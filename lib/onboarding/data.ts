import { cache } from "react";
import { loadHandbook } from "@/lib/certs/data";
import type { EmploymentType } from "@/lib/payroll/pay-profiles";
import { HR_BUCKET } from "@/lib/requests/proof";
import type { Rank } from "@/lib/requests/allowance";
import type { JobRole } from "@/lib/staff/employees";
import { createServiceClient } from "@/lib/supabase/server";
import type { UserRole } from "@/lib/types";
import {
  HR_DOC_KINDS,
  docsFor,
  type DocKind,
  type Files,
  type InsuranceDone,
  type JoinForm,
  type OnboardingStatus,
  type Plain,
  type SignedDoc,
} from "./rules";

/**
 * 報到、員工基本資料的讀取(migration-2.69),全部 service role — 登入者的連線讀不到這幾張表。
 * **呼叫前頁面 / action 要先驗過**(onboardingAccess、本人、或報到連結的通行碼)。
 * secret 欄位是加密過的,要看內容用 seal.ts 的 unseal()。
 */

type Db = ReturnType<typeof createServiceClient>;

export function isMissingOnboarding(e: { code?: string } | null | undefined): boolean {
  return e?.code === "42P01" || e?.code === "PGRST205" || e?.code === "PGRST202" || e?.code === "42703";
}

/* ------------------------------------------------------------------ */
/* 待辦數字                                                              */
/* ------------------------------------------------------------------ */

export type OnboardingTodo = { review: number; approve: number; arrive: number; insurance: number; edits: number };

/** 導覽列的紅色數字、報到頁的分頁共用;同一個 request 只查一次,讀不到就當沒有 */
export const loadOnboardingTodo = cache(async (userId: string): Promise<OnboardingTodo | null> => {
  const { data, error } = await createServiceClient().rpc("onboarding_todo", { p_uid: userId });
  if (error) {
    if (!isMissingOnboarding(error)) console.error("[onboarding] 讀待辦數字失敗:", error.message);
    return null;
  }
  return data as OnboardingTodo | null;
});

export function onboardingTodoCount(t: OnboardingTodo | null): number {
  return t ? t.review + t.approve + t.arrive + t.insurance + t.edits : 0;
}

/* ------------------------------------------------------------------ */
/* 報到                                                                 */
/* ------------------------------------------------------------------ */

export type Onboarding = {
  id: string;
  full_name: string;
  company: string;
  unit: string;
  title: string;
  job_role: JobRole;
  rank: Rank;
  employment_type: EmploymentType;
  phone: string;
  plan_on: string;
  status: OnboardingStatus;
  return_reason: string | null;
  token: string;
  link_to: string;
  tries: number;
  pass: string | null;
  form: JoinForm;
  secret: string | null;
  files: Files;
  docs: SignedDoc[];
  handbook_id: string | null;
  sign_path: string | null;
  signed_on: string | null;
  amount: number | null;
  role: UserRole | null;
  grade: number | null;
  insured_company: string | null;
  username: string | null;
  proposed_by: string | null;
  proposed_on: string | null;
  approved_by: string | null;
  approved_on: string | null;
  account_id: string | null;
  employee_id: string | null;
  hired_on: string | null;
  insurance: InsuranceDone;
  proposer: { full_name: string } | null;
  approver: { full_name: string } | null;
};
const ONE = "*, proposer:profiles!onboardings_proposed_by_fkey(full_name), approver:profiles!onboardings_approved_by_fkey(full_name)";

async function one(column: "id" | "token" | "account_id", value: string): Promise<Onboarding | null> {
  const { data, error } = await createServiceClient()
    .from("onboardings")
    .select(ONE)
    .eq(column, value)
    .order("created_at", { ascending: false })
    .limit(1)
    .maybeSingle<Onboarding>();
  if (isMissingOnboarding(error)) return null;
  if (error) throw new Error("讀取報到資料失敗：" + error.message);
  return data;
}
export const loadOnboarding = (id: string) => one("id", id);
export const loadByToken = (token: string) => one("token", token);
/** 自己報到時簽的那一份(帳號 id 就是員工 id) */
export const loadMyOnboarding = (accountId: string) => one("account_id", accountId);

export type OnboardingLine = Pick<
  Onboarding,
  "id" | "full_name" | "company" | "unit" | "title" | "plan_on" | "status" | "link_to" | "tries" | "employment_type" | "hired_on" | "insurance" | "employee_id"
>;

export async function loadOnboardings(): Promise<{ list: OnboardingLine[]; missing: boolean }> {
  const { data, error } = await createServiceClient()
    .from("onboardings")
    .select("id, full_name, company, unit, title, plan_on, status, link_to, tries, employment_type, hired_on, insurance, employee_id")
    .order("plan_on", { ascending: false })
    .limit(300)
    .returns<OnboardingLine[]>();
  if (isMissingOnboarding(error)) return { list: [], missing: true };
  if (error) throw new Error("讀取報到名單失敗：" + error.message);
  return { list: data ?? [], missing: false };
}

/** 核定了還沒到職:不能打卡。讀不到不能擋打卡 */
export async function notArrivedYet(accountId: string): Promise<boolean> {
  const { data, error } = await createServiceClient()
    .from("onboardings")
    .select("id")
    .eq("account_id", accountId)
    .eq("status", "arrive")
    .limit(1);
  if (error && !isMissingOnboarding(error)) console.error("[onboarding] 讀到職狀態失敗:", error.message);
  return (data?.length ?? 0) > 0;
}

/** 把一位新人傳上來的檔案全部刪掉(沒來報到) */
export async function dropJoinFiles(db: Db, onboardingId: string): Promise<void> {
  const folder = joinFolder(onboardingId);
  const { data, error } = await db.storage.from(HR_BUCKET).list(folder, { limit: 200 });
  if (error) throw new Error("檔案刪不掉，請再試一次");
  if (!data?.length) return;
  const gone = await db.storage.from(HR_BUCKET).remove(data.map((f) => `${folder}/${f.name}`));
  if (gone.error) throw new Error("檔案刪不掉，請再試一次");
}
export const joinFolder = (onboardingId: string) => `join/${onboardingId}`;

/* ------------------------------------------------------------------ */
/* 文件                                                                 */
/* ------------------------------------------------------------------ */

export type HrDoc = { kind: DocKind; id: string; version: string; body: string };

/** 現在用的每一種文件(員工守則也算);還沒放的就沒有那一項 */
export async function loadCurrentDocs(): Promise<Map<DocKind, HrDoc>> {
  const db = createServiceClient();
  const [handbook, ...rows] = await Promise.all([
    loadHandbook(),
    ...HR_DOC_KINDS.map((kind) =>
      db
        .from("hr_documents")
        .select("kind, id, version, body")
        .eq("kind", kind)
        .order("published_at", { ascending: false })
        .limit(1)
        .maybeSingle<HrDoc>(),
    ),
  ]);
  const out = new Map<DocKind, HrDoc>();
  if (handbook) out.set("handbook", { kind: "handbook", id: handbook.id, version: handbook.version, body: handbook.body });
  for (const r of rows) {
    if (r.error && !isMissingOnboarding(r.error)) throw new Error("讀取報到文件失敗：" + r.error.message);
    if (r.data) out.set(r.data.kind, r.data);
  }
  return out;
}

/** 這種薪制的人要簽的,還缺哪幾份沒放上來 */
export function missingDocs(docs: ReadonlyMap<DocKind, HrDoc>, type: EmploymentType): DocKind[] {
  return docsFor(type).filter((k) => !docs.has(k));
}

/** 簽的那一版(不是現在的版本) */
export async function loadSignedDoc(d: SignedDoc): Promise<string | null> {
  const { data, error } = await createServiceClient()
    .from(d.kind === "handbook" ? "handbooks" : "hr_documents")
    .select("body")
    .eq("id", d.id)
    .maybeSingle();
  if (error) throw new Error("讀取文件失敗：" + error.message);
  return (data?.body as string | undefined) ?? null;
}

/* ------------------------------------------------------------------ */
/* 員工基本資料                                                          */
/* ------------------------------------------------------------------ */

export type Details = { form: Plain; secret: string | null; files: Files; updated_at: string };

export async function loadDetails(employeeId: string): Promise<{ details: Details | null; missing: boolean }> {
  const { data, error } = await createServiceClient()
    .from("employee_details")
    .select("form, secret, files, updated_at")
    .eq("employee_id", employeeId)
    .maybeSingle<Details>();
  if (isMissingOnboarding(error)) return { details: null, missing: true };
  if (error) throw new Error("讀取基本資料失敗：" + error.message);
  return { details: data, missing: false };
}

export type DetailEdit = {
  id: string;
  employee_id: string;
  next_form: Plain;
  next_secret: string | null;
  old_form: Plain;
  old_secret: string | null;
  secret_keys: string[];
  files: Files;
  status: "review" | "done" | "rejected";
  reason: string | null;
  submitted_on: string;
  decided_on: string | null;
  decider: { full_name: string } | null;
};

/** 一個人送過的更新,新的在前 */
export async function loadEdits(employeeId: string, limit = 20): Promise<DetailEdit[]> {
  const { data, error } = await createServiceClient()
    .from("detail_edits")
    .select("*, decider:profiles!detail_edits_decided_by_fkey(full_name)")
    .eq("employee_id", employeeId)
    .order("created_at", { ascending: false })
    .limit(limit)
    .returns<DetailEdit[]>();
  if (isMissingOnboarding(error)) return [];
  if (error) throw new Error("讀取更新紀錄失敗：" + error.message);
  return data ?? [];
}

export type PersonLine = { id: string; name: string; unit: string | null; title: string | null; company: string | null; filled: boolean; editing: boolean };

/** 在職的每個人:填過沒、有沒有更新等確認 */
export async function loadPeople(): Promise<PersonLine[]> {
  const db = createServiceClient();
  const [people, filled, edits] = await Promise.all([
    db.from("employees").select("id, full_name, unit, title, company").eq("is_active", true).order("full_name"),
    db.from("employee_details").select("employee_id").limit(1000),
    db.from("detail_edits").select("employee_id").eq("status", "review"),
  ]);
  if (people.error) throw new Error("讀取員工失敗：" + people.error.message);
  const has = new Set((filled.data ?? []).map((r) => r.employee_id as string));
  const open = new Set((edits.data ?? []).map((r) => r.employee_id as string));
  return (people.data ?? []).map((e) => ({
    id: e.id as string,
    name: e.full_name as string,
    unit: e.unit as string | null,
    title: e.title as string | null,
    company: e.company as string | null,
    filled: has.has(e.id as string),
    editing: open.has(e.id as string),
  }));
}

/* ------------------------------------------------------------------ */
/* 誰看過                                                               */
/* ------------------------------------------------------------------ */

export type PrivateView = { id: string; what: "sos" | "card"; viewed_at: string; viewer: { full_name: string } | null };

export async function loadViews(of: { employee: string } | { onboarding: string }): Promise<PrivateView[]> {
  const q = createServiceClient().from("private_views").select("id, what, viewed_at, viewer:profiles(full_name)");
  const { data, error } = await ("employee" in of ? q.eq("employee_id", of.employee) : q.eq("onboarding_id", of.onboarding))
    .order("viewed_at", { ascending: false })
    .limit(50)
    .returns<PrivateView[]>();
  if (error) throw new Error("讀取查看紀錄失敗：" + error.message);
  return data ?? [];
}

/** 先記下來才給看;記不下來就不給 */
export async function logView(db: Db, viewerId: string, what: "sos" | "card", of: { employee: string } | { onboarding: string }): Promise<void> {
  const { error } = await db.from("private_views").insert({
    viewer_id: viewerId,
    what,
    ...("employee" in of ? { employee_id: of.employee } : { onboarding_id: of.onboarding }),
  });
  if (error) throw new Error("這次查看沒有記錄成功，先不顯示，請再試一次");
}
