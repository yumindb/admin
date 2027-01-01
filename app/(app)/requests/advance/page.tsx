import { redirect } from "next/navigation";
import { hasOpenLeaving } from "@/lib/leaving/data";
import { LEAVING_NO_REQUEST } from "@/lib/leaving/types";
import { requirePage } from "@/lib/perms/page";
import { loadAdvanceStatus } from "@/lib/requests/data";
import { Crumbs, Empty } from "../ui";
import { AdvanceForm } from "./advance-form";

export const dynamic = "force-dynamic";

export default async function NewAdvancePage() {
  const { actor } = await requirePage("/requests/advance");
  const [s, leaving] = await Promise.all([loadAdvanceStatus(actor.id), hasOpenLeaving(actor.id)]);
  if (s && !s.settings.requests.advance_open) redirect("/requests");
  // ⚠ s 裡面有上限,不能傳給表單
  return (
    <div className="mx-auto max-w-7xl">
      <Crumbs current="預支薪水" />
      <h1 className="mb-5 text-2xl font-semibold text-primary md:text-3xl">預支薪水</h1>
      {!s ? (
        <Empty title="你的帳號不在員工名冊裡，請辦公室先到「人員管理」加上" />
      ) : leaving ? (
        <Empty title={LEAVING_NO_REQUEST} />
      ) : !s.active ? (
        <Empty title="目前尚未符合申請資格，請洽管理處" />
      ) : s.busy ? (
        <Empty title="已經有一張在處理，等那張結束再申請" />
      ) : (
        <AdvanceForm accountId={actor.id} />
      )}
    </div>
  );
}
