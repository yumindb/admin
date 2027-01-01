import Link from "next/link";
import { loadOvertimeContext } from "@/lib/overtime/data";
import { requirePage } from "@/lib/perms/page";
import { OvertimeRequestForm } from "./overtime-request-form";

export const dynamic = "force-dynamic";

export default async function NewOvertimePage() {
  const { actor } = await requirePage("/overtime/new");
  const loaded = await loadOvertimeContext(actor.id);
  return (
    <div className="mx-auto max-w-7xl">
      <nav className="mb-3 text-sm text-muted-foreground">
        <Link href="/overtime" className="hover:text-accent">
          加班
        </Link>
        <span className="mx-1.5">／</span>
        <span>申請加班</span>
      </nav>
      <h1 className="mb-5 text-2xl font-semibold text-primary md:text-3xl">申請加班</h1>
      {loaded ? (
        <OvertimeRequestForm
          context={loaded.context}
          comp={loaded.context.payType === "monthly" && !loaded.settings.new_pay.monthly_ot_payable}
        />
      ) : (
        <p className="rounded-lg border border-dashed border-border bg-card px-5 py-10 text-center text-base text-foreground">
          你的帳號不在員工名冊裡，請辦公室先到「人員管理」加上
        </p>
      )}
    </div>
  );
}
