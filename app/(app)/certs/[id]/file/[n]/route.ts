import { NextResponse } from "next/server";
import { tryGetActor } from "@/lib/auth/require-role";
import { certAccess } from "@/lib/certs/access";
import { loadCert } from "@/lib/certs/data";
import { hasPerm } from "@/lib/perms/server";
import { hrFileUrl } from "@/lib/requests/data";

/** 證照的檔案:驗過身分再轉到 5 分鐘的暫時連結。本人、會計、核定人;協理看不到體檢報告 */
export async function GET(_: Request, { params }: { params: Promise<{ id: string; n: string }> }) {
  const notFound = new NextResponse("找不到這個檔案", { status: 404, headers: { "content-type": "text/plain; charset=utf-8" } });
  const { id, n } = await params;
  if (!/^[0-9a-f-]{36}$/i.test(id) || !/^[1-3]$/.test(n)) return notFound;
  const actor = await tryGetActor();
  if (!actor || !(await hasPerm(actor, "mod.certs"))) return notFound;
  const found = await loadCert(id);
  if (!found) return notFound;
  if (found.cert.employee_id !== actor.id) {
    const access = await certAccess(actor);
    if (!access || (access === "view" && found.cert.kind === "health")) return notFound;
  }
  const url = await hrFileUrl(found.paths[Number(n) - 1] ?? null);
  return url ? NextResponse.redirect(url, { headers: { "cache-control": "private, no-store" } }) : notFound;
}
