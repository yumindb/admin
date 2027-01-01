import { redirect } from "next/navigation";
import { todayLocalDate } from "@/lib/daily-log";
import { canHandleLeaving } from "@/lib/leaving/access";
import { loadActivePeople } from "@/lib/leaving/data";
import { requirePage } from "@/lib/perms/page";
import { LeavingCrumbs } from "../ui";
import { PaperForm } from "./paper-form";

export const dynamic = "force-dynamic";

export default async function EnterLeavingPage() {
  const { actor } = await requirePage("/leaving/new");
  if (!(await canHandleLeaving(actor))) redirect("/leaving");
  const people = (await loadActivePeople()).filter((p) => p.id !== actor.id);
  return (
    <div className="mx-auto max-w-7xl">
      <LeavingCrumbs current="登記紙本離職單" />
      <h1 className="mb-5 text-2xl font-semibold text-primary md:text-3xl">登記紙本離職單</h1>
      <PaperForm people={people} today={todayLocalDate()} />
    </div>
  );
}
