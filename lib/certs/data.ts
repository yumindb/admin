import { cache } from "react";
import { todayLocalDate } from "@/lib/daily-log";
import { addDays } from "@/lib/payroll/schedule";
import { loadPayrollSettings } from "@/lib/payroll/settings";
import { createServiceClient } from "@/lib/supabase/server";
import { expiringCerts, trainBack, type Cert, type Handbook, type TrainRow } from "./rules";

/**
 * 證照與守則的讀取(migration-2.66),全部 service role — 登入者的連線讀不到這三張表。
 * **呼叫前頁面 / action 要先驗過這個人能看誰的**(自己的,或 certAccess)。
 */

type Admin = ReturnType<typeof createServiceClient>;

export function isMissingCerts(e: { code?: string } | null | undefined): boolean {
  return e?.code === "42P01" || e?.code === "PGRST205" || e?.code === "PGRST202" || e?.code === "42703";
}

export type CertTodo = { mine: number; handbook: boolean; review: number };
const NO_TODO: CertTodo = { mine: 0, handbook: false, review: 0 };

/** 導覽列的紅色數字、打卡頁與「我的資料」的提醒共用;同一個 request 只查一次,讀不到就當沒有 */
export const loadCertTodo = cache(async (userId: string): Promise<CertTodo> => {
  const { data, error } = await createServiceClient().rpc("certs_todo", { p_uid: userId });
  if (error) {
    if (!isMissingCerts(error)) console.error("[certs] 讀待辦數字失敗:", error.message);
    return NO_TODO;
  }
  return (data as CertTodo | null) ?? NO_TODO;
});

export function certTodoCount(t: CertTodo): number {
  return t.mine + (t.handbook ? 1 : 0) + t.review;
}

const COLUMNS =
  "id, employee_id, kind, name, cert_no, got_on, exp_on, files, status, reject_reason, trained, due_on, cost, bound, years, agreed_on, employee:employees!inner(full_name, is_active)";
type Row = Omit<Cert, "person" | "files"> & { files: string[]; employee: { full_name: string; is_active: boolean } };
const toCert = ({ employee, files, ...r }: Row): Cert => ({ ...r, files: files.length, person: employee.full_name });

/** 自己的。missing = 資料庫還沒更新 */
export async function loadMyCerts(employeeId: string): Promise<{ list: Cert[]; missing: boolean }> {
  const { data, error } = await createServiceClient()
    .from("employee_certs")
    .select(COLUMNS)
    .eq("employee_id", employeeId)
    .order("created_at", { ascending: false })
    .returns<Row[]>();
  if (isMissingCerts(error)) return { list: [], missing: true };
  if (error) throw new Error("讀取證照失敗：" + error.message);
  return { list: (data ?? []).map(toCert), missing: false };
}

/** 在職的人全部的。協理看不到體檢報告 */
export async function loadAllCerts(withHealth: boolean): Promise<{ list: Cert[]; missing: boolean }> {
  let q = createServiceClient().from("employee_certs").select(COLUMNS).eq("employee.is_active", true);
  if (!withHealth) q = q.neq("kind", "health");
  const { data, error } = await q.order("created_at", { ascending: false }).limit(1000).returns<Row[]>();
  if (isMissingCerts(error)) return { list: [], missing: true };
  if (error) throw new Error("讀取證照失敗：" + error.message);
  return { list: (data ?? []).map(toCert), missing: false };
}

/** 一張,連檔案路徑一起(不要傳到瀏覽器) */
export async function loadCert(id: string): Promise<{ cert: Cert; paths: string[]; signPath: string | null } | null> {
  const { data, error } = await createServiceClient()
    .from("employee_certs")
    .select(`${COLUMNS}, sign_path`)
    .eq("id", id)
    .maybeSingle<Row & { sign_path: string | null }>();
  if (error) throw new Error("讀取證照失敗：" + error.message);
  if (!data) return null;
  const { sign_path, ...row } = data;
  return { cert: toCert(row), paths: row.files, signPath: sign_path };
}

/* ------------------------------------------------------------------ */
/* 離職:進修費用繳回                                                     */
/* ------------------------------------------------------------------ */

/**
 * 有簽約定書、服務期間還沒做滿的。上傳了但會計還沒確認的也算取得:
 * 不能因為公司還沒按確認,就叫人全額繳回。
 */
export async function loadTrainDue(db: Admin, employeeId: string, leftOn: string): Promise<TrainRow[]> {
  const { data, error } = await db
    .from("employee_certs")
    .select("id, name, cost, years, got_on, status")
    .eq("employee_id", employeeId)
    .eq("bound", true)
    .not("agreed_on", "is", null);
  if (isMissingCerts(error)) return [];
  if (error) throw new Error("讀取進修約定失敗：" + error.message);
  return (data ?? [])
    .map((c) => ({
      id: c.id as string,
      name: c.name as string,
      back: trainBack(
        {
          cost: c.cost as number,
          years: c.years as number,
          gotOn: c.status === "filed" || c.status === "review" ? (c.got_on as string) : null,
        },
        leftOn,
      ),
    }))
    .filter((r) => r.back > 0);
}

/**
 * 自己快到期、剛過期(30 天內)的證照。換過新的(同名、到期日更晚或等會計確認)就不算。
 * 首頁與打卡頁每次都會查,讀不到就當沒有。
 */
export const loadMyExpiring = cache(async (employeeId: string, today: string): Promise<{ name: string; exp_on: string }[]> => {
  const db = createServiceClient();
  const [{ training }, { data, error }] = await Promise.all([
    loadPayrollSettings(db),
    db.from("employee_certs").select("name, exp_on, status").eq("employee_id", employeeId).in("status", ["filed", "review"]),
  ]);
  if (error) {
    if (!isMissingCerts(error)) console.error("[certs] 讀自己快到期的證照失敗:", error.message);
    return [];
  }
  return expiringCerts((data ?? []) as { name: string; exp_on: string | null; status: string }[], today, training.soon_days);
});

/* ------------------------------------------------------------------ */
/* 守則                                                                 */
/* ------------------------------------------------------------------ */

export async function loadHandbook(): Promise<Handbook | null> {
  const { data, error } = await createServiceClient()
    .from("handbooks")
    .select("id, version, body, changes")
    .order("published_at", { ascending: false })
    .limit(1)
    .maybeSingle<Handbook>();
  if (isMissingCerts(error)) return null;
  if (error) throw new Error("讀取員工守則失敗：" + error.message);
  return data;
}

export async function loadMyHandbookSign(handbookId: string, employeeId: string): Promise<string | null> {
  const { data, error } = await createServiceClient()
    .from("handbook_signs")
    .select("signed_on")
    .eq("handbook_id", handbookId)
    .eq("employee_id", employeeId)
    .maybeSingle();
  if (error) throw new Error("讀取簽認紀錄失敗：" + error.message);
  return (data?.signed_on as string | undefined) ?? null;
}

export type HandbookSigner = {
  id: string;
  name: string;
  /** 有沒有能登入的帳號;沒有的簽紙本 */
  account: boolean;
  signedOn: string | null;
  /** 簽名圖的暫時連結;紙本簽的是 null */
  signature: string | null;
};

/** 在職的人誰簽了誰還沒。核定人不用簽 */
export async function loadHandbookSigners(handbookId: string): Promise<HandbookSigner[]> {
  const db = createServiceClient();
  const [people, signs, accounts] = await Promise.all([
    db.from("employees").select("id, full_name").eq("is_active", true).neq("role", "owner").order("full_name"),
    db.from("handbook_signs").select("employee_id, signed_on, sign_path").eq("handbook_id", handbookId),
    db.from("profiles").select("id").eq("is_active", true),
  ]);
  const error = people.error ?? signs.error ?? accounts.error;
  if (error) throw new Error("讀取簽認名單失敗：" + error.message);
  const paths = (signs.data ?? []).map((s) => s.sign_path as string | null).filter((p): p is string => Boolean(p));
  const urls = new Map<string, string>();
  if (paths.length > 0) {
    const res = await db.storage.from("hr-files").createSignedUrls(paths, 300);
    if (res.error) console.error("[certs] 讀簽名失敗:", res.error.message);
    for (const u of res.data ?? []) if (u.path && u.signedUrl) urls.set(u.path, u.signedUrl);
  }
  const has = new Set((accounts.data ?? []).map((a) => a.id as string));
  const signed = new Map((signs.data ?? []).map((s) => [s.employee_id as string, s]));
  return (people.data ?? []).map((p) => {
    const s = signed.get(p.id as string);
    return {
      id: p.id as string,
      name: p.full_name as string,
      account: has.has(p.id as string),
      signedOn: (s?.signed_on as string | undefined) ?? null,
      signature: s?.sign_path ? (urls.get(s.sign_path as string) ?? null) : null,
    };
  });
}

/* ------------------------------------------------------------------ */
/* 到期提醒                                                             */
/* ------------------------------------------------------------------ */

/**
 * 到期前幾天(設定)提醒一次:本人一則;會計、協理合併成一則。
 * 正式站每晚的排程跑,看得到名單的人打開「證照與守則」時也跑。失敗只記錄。
 */
export async function remindExpiringCerts(today = todayLocalDate()): Promise<number> {
  try {
    const db = createServiceClient();
    const { training } = await loadPayrollSettings(db);
    const { data, error } = await db
      .from("employee_certs")
      .select("id, name, exp_on, reminded_for, employee:employees!inner(id, is_active)")
      .eq("status", "filed")
      .eq("employee.is_active", true)
      .lte("exp_on", addDays(today, training.soon_days))
      .limit(500)
      .returns<{ id: string; name: string; exp_on: string; reminded_for: string | null; employee: { id: string } }[]>();
    if (error) {
      if (!isMissingCerts(error)) console.error("[certs] 讀快到期的證照失敗:", error.message);
      return 0;
    }
    const due = [];
    for (const c of data ?? []) {
      if (c.reminded_for === c.exp_on) continue;
      // 先標記再寄:兩個人同時打開頁面也只會寄一次
      const mark = db.from("employee_certs").update({ reminded_for: c.exp_on }).eq("id", c.id);
      const { data: mine } = await (c.reminded_for ? mark.eq("reminded_for", c.reminded_for) : mark.is("reminded_for", null)).select("id");
      if (mine?.length) due.push({ id: c.id, name: c.name, expOn: c.exp_on, employeeId: c.employee.id });
    }
    if (due.length > 0) {
      const { messageCertsExpiring } = await import("@/lib/notifications/events");
      await messageCertsExpiring(due, today);
    }
    return due.length;
  } catch (e) {
    console.error("[certs] 到期提醒失敗:", (e as Error).message);
    return 0;
  }
}
