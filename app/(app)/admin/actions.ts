"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { links } from "@/lib/links";
import { permDef } from "@/lib/modules";
import { noteActivity } from "@/lib/monitor/server";
import { permEnabled } from "@/lib/admin/perm-view";
import { setPermOverride, type SetPermResult } from "@/lib/perms/admin";
import { requirePerm } from "@/lib/perms/server";
import { ADMIN_PERM } from "./admin-ui";

const Input = z.object({
  userId: z.string().uuid(),
  permKey: z.string().max(80),
  effect: z.enum(["grant", "deny"]).nullable(),
});

/**
 * 對某個人開通 / 關閉一個權限,或改回照角色。
 * 誰能改誰的什麼(不能改自己、只有核定人能改、只能開給特定角色)在 lib/perms/rules.ts,setPermOverride 每次重驗。
 */
export async function setPersonPermAction(input: z.input<typeof Input>): Promise<SetPermResult> {
  try {
    await requirePerm(ADMIN_PERM);
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : "權限不足" };
  }
  const parsed = Input.safeParse(input);
  if (!parsed.success) return { ok: false, error: "資料格式不對，請重新整理再試" };
  const { userId, permKey, effect } = parsed.data;
  const def = permDef(permKey);
  if (!def || !permEnabled(permKey)) return { ok: false, error: "沒有這個權限" };

  const text = effect === "grant" ? "開通" : effect === "deny" ? "關閉" : "改回照角色";
  void noteActivity({ target: links.adminPerson(userId), detail: `${def.label}：${text}` });
  const res = await setPermOverride({ targetUserId: userId, permKey, effect, note: "管理員後台" });
  if (!res.ok) return res;
  revalidatePath("/admin");
  revalidatePath(links.adminPerson(userId));
  return { ok: true };
}
