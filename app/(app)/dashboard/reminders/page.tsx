import Link from "next/link";
import { redirect } from "next/navigation";
import { tryGetActor } from "@/lib/auth/require-role";
import { createClient } from "@/lib/supabase/server";
import { loadAlertThresholds } from "@/lib/alerts/settings";
import { RemindersForm } from "./reminders-form";

export const dynamic = "force-dynamic";

/** 提醒天數設定(只有核定人;從儀表板最下面進來)。改了全公司一起變。 */
export default async function RemindersPage() {
  const actor = await tryGetActor();
  if (!actor) redirect("/login");
  if (actor.role !== "owner") redirect("/");

  const limits = await loadAlertThresholds(await createClient());

  return (
    <div className="mx-auto max-w-3xl">
      <nav className="mb-3 text-sm text-muted-foreground">
        <Link href="/dashboard" className="hover:text-accent">儀表板</Link>
        <span className="mx-1.5">／</span>
        <span>提醒天數</span>
      </nav>
      <h1 className="mb-6 text-2xl font-semibold text-primary md:text-3xl">提醒天數</h1>
      <RemindersForm initial={limits} />
    </div>
  );
}
