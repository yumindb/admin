"use server";

import { z } from "zod";
import { noteActivity } from "@/lib/monitor/server";
import { FIRST_AID_ONLY, canSeeFirstAid } from "@/lib/onboarding/access";
import { loadDetails, logView } from "@/lib/onboarding/data";
import { unseal } from "@/lib/onboarding/seal";
import { requirePerm } from "@/lib/perms/server";
import { createServiceClient } from "@/lib/supabase/server";

export type FirstAid = {
  name: string;
  /** 本人填過沒 */
  filled: boolean;
  phone: string;
  blood: string;
  ill: string;
  contacts: { name: string; rel: string; phone: string }[];
};

/** 急救時看一個人的血型、疾病、緊急聯絡人。先留紀錄才給看;只回這幾項 */
export async function firstAidAction(employeeId: string): Promise<{ ok: true; person: FirstAid } | { ok: false; error: string }> {
  try {
    const actor = await requirePerm("mod.day-check");
    if (!(await canSeeFirstAid(actor))) return { ok: false, error: FIRST_AID_ONLY };
    if (!z.string().uuid().safeParse(employeeId).success) return { ok: false, error: "找不到這個人，請重新整理" };
    const db = createServiceClient();
    const [{ data: e }, { details }] = await Promise.all([
      db.from("employees").select("full_name, phone").eq("id", employeeId).eq("is_active", true).maybeSingle(),
      loadDetails(employeeId),
    ]);
    if (!e) return { ok: false, error: "找不到這個人，請重新整理" };
    await logView(db, actor.id, "sos", { employee: employeeId });
    void noteActivity({ target: "/day-check/first-aid" });
    const secret = await unseal(details?.secret);
    const f = details?.form ?? {};
    return {
      ok: true,
      person: {
        name: e.full_name as string,
        filled: details !== null,
        phone: f.phone ?? (e.phone as string | null) ?? "",
        blood: secret.blood ?? "",
        ill: secret.ill === "有" ? (secret.ill_note ?? "有") : (secret.ill ?? ""),
        contacts: ([1, 2] as const)
          .map((n) => ({ name: f[`c${n}_name`] ?? "", rel: f[`c${n}_rel`] ?? "", phone: f[`c${n}_phone`] ?? "" }))
          .filter((c) => c.phone),
      },
    };
  } catch (e) {
    return { ok: false, error: e instanceof Error && e.message ? e.message : "讀取失敗，請再試一次" };
  }
}
