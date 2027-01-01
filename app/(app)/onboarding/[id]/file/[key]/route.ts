import { NextResponse } from "next/server";
import { tryGetActor } from "@/lib/auth/require-role";
import { onboardingAccess } from "@/lib/onboarding/access";
import { loadOnboarding, logView } from "@/lib/onboarding/data";
import { isFileKey } from "@/lib/onboarding/rules";
import { hasPerm } from "@/lib/perms/server";
import { hrFileUrl } from "@/lib/requests/data";
import { createServiceClient } from "@/lib/supabase/server";

/** 新人附的證件:驗過身分、記下誰看的,再轉到 5 分鐘的暫時連結。協理看不到體檢報告 */
export async function GET(_: Request, { params }: { params: Promise<{ id: string; key: string }> }) {
  const notFound = new NextResponse("找不到這個檔案", { status: 404, headers: { "content-type": "text/plain; charset=utf-8" } });
  const { id, key } = await params;
  if (!/^[0-9a-f-]{36}$/i.test(id) || !isFileKey(key)) return notFound;
  const actor = await tryGetActor();
  if (!actor || !(await hasPerm(actor, "mod.onboarding"))) return notFound;
  const access = await onboardingAccess(actor);
  if (!access.review || (key === "health" && !access.handle)) return notFound;
  const row = await loadOnboarding(id);
  if (!row || !["review", "approve", "arrive"].includes(row.status) || !row.files[key]) return notFound;
  await logView(createServiceClient(), actor.id, "card", { onboarding: id });
  const url = await hrFileUrl(row.files[key]);
  return url ? NextResponse.redirect(url, { headers: { "cache-control": "private, no-store" } }) : notFound;
}
