import Link from "next/link";
import { redirect } from "next/navigation";
import { loadActivePeople } from "@/lib/leaving/data";
import { canSeeFirstAid } from "@/lib/onboarding/access";
import { requirePage } from "@/lib/perms/page";
import { FirstAidPicker } from "./picker";

export const dynamic = "force-dynamic";

/** 工地有人受傷、昏倒時用:選人 → 血型、疾病、緊急聯絡人。不能匯出 */
export default async function FirstAidPage() {
  const { actor } = await requirePage("/day-check/first-aid");
  if (!(await canSeeFirstAid(actor))) redirect("/day-check");
  return (
    <div className="mx-auto max-w-3xl">
      <nav className="mb-3 text-sm text-muted-foreground">
        <Link href="/day-check" className="hover:text-accent">
          出工核對
        </Link>
        <span className="mx-1.5">／</span>
        <span>急救資料</span>
      </nav>
      <h1 className="text-2xl font-semibold text-primary md:text-3xl">急救資料</h1>
      <p className="mb-5 mt-1.5 text-lg font-semibold text-destructive">
        先打{" "}
        <a href="tel:119" className="underline underline-offset-4">
          119
        </a>
        ，再打給緊急聯絡人。
      </p>
      <FirstAidPicker people={await loadActivePeople()} />
      <p className="mt-6 text-sm text-muted-foreground">急救時才看，看誰的都會留紀錄。不能拿來當面試、考核的參考。</p>
    </div>
  );
}
