"use server";

import { revalidatePath } from "next/cache";
import { after } from "next/server";
import { z } from "zod";
import { loadMyPunches } from "@/lib/attendance/my-punches";
import { taipeiClock, taipeiDay } from "@/lib/attendance/punch";
import { PUNCH_OFF_MESSAGE, loadPunchEnabled, loadPunchPlaces } from "@/lib/attendance/settings";
import { todayLocalDate } from "@/lib/daily-log";
import { isMissingDayCheck } from "@/lib/day-check/data";
import { PUNCH_REQUEST_DAYS, punchFits } from "@/lib/day-check/rules";
import { dayLabel } from "@/lib/leaves/rules";
import { noteActivity } from "@/lib/monitor/server";
import { isMonthClosed } from "@/lib/payroll/month-close-data";
import { addDays, isIsoDate, isValidTime } from "@/lib/payroll/schedule";
import { requirePerm } from "@/lib/perms/server";
import { createClient, createServiceClient } from "@/lib/supabase/server";

/** 補打卡申請(migration-2.68):本人送出、主管在「出工核對」確認。核准了才補進打卡紀錄 */
export type PunchRequestResult = { ok: true } | { ok: false; error: string };

const fail = (error: string): PunchRequestResult => ({ ok: false, error });
const message = (e: unknown) => (e instanceof Error && e.message ? e.message : "權限不足");

const Time = z.string().refine((t) => t === "" || isValidTime(t), "時間格式錯誤");
const Ask = z
  .object({
    missing: z.enum(["in", "out", "both"]),
    date: z.string().refine(isIsoDate, "要選哪一天"),
    in: Time,
    out: Time,
    caseId: z.string().uuid().nullable(),
    placeId: z.string().max(60).nullable(),
    reason: z.string().trim().min(2, "要選原因").max(100, "原因最多 100 個字"),
  })
  .superRefine((d, c) => {
    if (d.missing !== "out" && !d.in) c.addIssue({ code: "custom", message: "要填幾點上班" });
    if (d.missing !== "in" && !d.out) c.addIssue({ code: "custom", message: "要填幾點下班" });
  });

export async function requestPunchAction(input: z.input<typeof Ask>): Promise<PunchRequestResult> {
  let me: Awaited<ReturnType<typeof requirePerm>>;
  try {
    me = await requirePerm("mod.attendance");
  } catch (e) {
    return fail(message(e));
  }
  const parsed = Ask.safeParse(input);
  if (!parsed.success) return fail(parsed.error.issues[0]?.message ?? "有欄位填得不對");
  const d = parsed.data;
  const today = todayLocalDate();
  if (d.date > today) return fail("還沒到的日子不能補打卡");
  if (d.date < addDays(today, -PUNCH_REQUEST_DAYS)) return fail(`只能補 ${PUNCH_REQUEST_DAYS} 天內的，更早的請跟會計說`);

  const supabase = await createClient();
  const db = createServiceClient();
  const at = (hm: string) => `${d.date}T${hm}:00+08:00`;
  const want = { ...(d.missing !== "out" ? { in: at(d.in) } : {}), ...(d.missing !== "in" ? { out: at(d.out) } : {}) };
  const [on, places, locked, events, open, person, chosen] = await Promise.all([
    loadPunchEnabled(),
    loadPunchPlaces(),
    isMonthClosed(db, d.date.slice(0, 7)),
    loadMyPunches(supabase, me.id, `${addDays(d.date, -1)}T00:00:00+08:00`, `${addDays(d.date, 2)}T00:00:00+08:00`),
    db.from("punch_requests").select("id").eq("user_id", me.id).eq("work_date", d.date).eq("status", "pending").limit(1),
    db.from("employees").select("id").eq("id", me.id).eq("is_active", true).maybeSingle(),
    d.caseId ? supabase.from("cases").select("id, name").eq("id", d.caseId).maybeSingle() : null,
  ]);
  if (!on) return fail(PUNCH_OFF_MESSAGE);
  if (open.error) return fail(isMissingDayCheck(open.error) ? "補打卡還沒開放，請先跟辦公室說" : "讀取失敗，請再試一次");
  if (!person.data) return fail("你的帳號還沒在員工名冊裡，請先跟辦公室說");
  if (locked) return fail("那個月的薪資已經結算，不能再補打卡，請跟會計說");
  if (open.data?.length) return fail("那天已經送過一張，等主管確認；要改的話先取消那一張");

  const fit = punchFits(events, want, Date.now());
  if (!fit.ok) return fail(fit.error);
  // 只補下班的,地點就是那張上班卡的
  let site: { case_id: string | null; place_id: string | null; place_name: string | null; label: string };
  if (d.missing === "out" && fit.site) {
    const place = fit.site.place_id ? { place_id: fit.site.place_id, place_name: fit.site.label.slice(0, 60) } : { place_id: null, place_name: null };
    site = { case_id: fit.site.case_id, ...place, label: fit.site.label };
  } else if (d.caseId) {
    if (!chosen?.data) return fail("找不到這個工地，請重新整理");
    site = { case_id: d.caseId, place_id: null, place_name: null, label: chosen.data.name as string };
  } else {
    const place = places.find((p) => p.id === d.placeId);
    if (!place) return fail("要選在哪裡");
    site = { case_id: null, place_id: place.id, place_name: place.name, label: place.name };
  }

  const { data, error } = await db
    .from("punch_requests")
    .insert({
      user_id: me.id,
      work_date: d.date,
      case_id: site.case_id,
      place_id: site.place_id,
      place_name: site.place_name,
      in_at: want.in ?? null,
      out_at: want.out ?? null,
      reason: d.reason,
    })
    .select("id")
    .single();
  if (error) {
    console.error("[punch-request] 送出失敗:", error.message);
    return fail("沒有送出去，請再試一次");
  }
  const text = [
    dayLabel(d.date),
    want.in ? `上班 ${taipeiClock(want.in)}` : "",
    want.out ? `下班 ${taipeiClock(want.out)}` : "",
    site.label,
  ]
    .filter(Boolean)
    .join(" ");
  after(async () => {
    const { notifyPunchRequest } = await import("@/lib/notifications/events");
    await notifyPunchRequest({ requestId: data.id as string, userId: me.id, name: me.fullName ?? "員工", text, reason: d.reason });
  });
  void noteActivity({ target: "/attendance", detail: `補打卡 ${taipeiDay(want.in ?? want.out!)}` });
  revalidatePath("/", "layout");
  return { ok: true };
}

/** 還沒確認的可以自己取消 */
export async function cancelPunchRequestAction(id: string): Promise<PunchRequestResult> {
  let me: Awaited<ReturnType<typeof requirePerm>>;
  try {
    me = await requirePerm("mod.attendance");
  } catch (e) {
    return fail(message(e));
  }
  if (!z.string().uuid().safeParse(id).success) return fail("找不到這張申請");
  const { data, error } = await createServiceClient()
    .from("punch_requests")
    .update({ status: "cancelled", decided_at: new Date().toISOString(), decided_by: me.id })
    .eq("id", id)
    .eq("user_id", me.id)
    .eq("status", "pending")
    .select("id");
  if (error) return fail("沒有取消成功，請再試一次");
  if (!data?.length) return fail("主管已經處理過了，請重新整理");
  revalidatePath("/", "layout");
  return { ok: true };
}
