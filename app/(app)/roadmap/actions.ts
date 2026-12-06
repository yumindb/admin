"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { requireRole } from "@/lib/auth/require-role";
import { createServiceClient } from "@/lib/supabase/server";
import { FEATURES } from "./content";
import { ROADMAP_RANKING_KEY } from "./ranking";

export type SaveRankingResult = { ok: true; savedAt: string } | { ok: false; error: string };

const inputSchema = z.object({
  order: z.array(z.string()).max(50),
  note: z.string().max(1000),
});

/**
 * 存 Phil 排的功能先後（app_settings 的 roadmap.ranking 一列，整份覆寫）。
 * 只有核定人（owner）能存；app_settings 沒開 INSERT / UPDATE policy，所以走 service-role。
 */
export async function saveRoadmapRankingAction(input: unknown): Promise<SaveRankingResult> {
  let actor;
  try {
    actor = await requireRole(["owner"]);
  } catch {
    return { ok: false, error: "只有核定人可以儲存排序" };
  }

  const parsed = inputSchema.safeParse(input);
  if (!parsed.success) return { ok: false, error: "排序資料格式不對，請重新整理頁面再試" };

  // 只收認得的 key、去重；漏掉的接在最後面，存下來的一定是完整的一份
  const known = new Set(FEATURES.map((f) => f.key));
  const seen = new Set<string>();
  const order = parsed.data.order.filter((k) => known.has(k) && !seen.has(k) && seen.add(k));
  for (const f of FEATURES) if (!seen.has(f.key)) order.push(f.key);

  const savedAt = new Date().toISOString();
  const { error } = await createServiceClient()
    .from("app_settings")
    .upsert(
      {
        key: ROADMAP_RANKING_KEY,
        value: { order, note: parsed.data.note.trim(), savedBy: actor.fullName ?? "", savedAt },
        description: "預計時程頁（/roadmap）：核定人排的功能先後。order 是 app/(app)/roadmap/content.ts 的 FEATURES key。",
        updated_by: actor.id,
        updated_at: savedAt,
      },
      { onConflict: "key" },
    );
  if (error) return { ok: false, error: "儲存失敗：" + error.message };

  revalidatePath("/roadmap");
  return { ok: true, savedAt };
}
