import { NextResponse } from "next/server";
import { tryGetActor } from "@/lib/auth/require-role";
import { onboardingAccess } from "@/lib/onboarding/access";
import { loadDetails, loadEdits, logView } from "@/lib/onboarding/data";
import { isFileKey } from "@/lib/onboarding/rules";
import { hasPerm } from "@/lib/perms/server";
import { hrFileUrl } from "@/lib/requests/data";
import { createServiceClient } from "@/lib/supabase/server";

/** 員工的證件(?edit=1 = 這次送來還沒確認的)。只有會計以上,打開就留紀錄 */
export async function GET(req: Request, { params }: { params: Promise<{ id: string; key: string }> }) {
  const notFound = new NextResponse("找不到這個檔案", { status: 404, headers: { "content-type": "text/plain; charset=utf-8" } });
  const { id, key } = await params;
  if (!/^[0-9a-f-]{36}$/i.test(id) || !isFileKey(key)) return notFound;
  const actor = await tryGetActor();
  if (!actor || !(await hasPerm(actor, "mod.onboarding")) || !(await onboardingAccess(actor)).handle) return notFound;
  const files =
    new URL(req.url).searchParams.get("edit") === "1"
      ? (await loadEdits(id, 1)).find((e) => e.status === "review")?.files
      : (await loadDetails(id)).details?.files;
  const path = files?.[key];
  if (!path) return notFound;
  await logView(createServiceClient(), actor.id, "card", { employee: id });
  const url = await hrFileUrl(path);
  return url ? NextResponse.redirect(url, { headers: { "cache-control": "private, no-store" } }) : notFound;
}
