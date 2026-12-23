import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { tryGetActor } from "@/lib/auth/require-role";
import { emailToUsername } from "@/lib/auth/username";
import { modPerm } from "@/lib/modules";
import { hasPerm } from "@/lib/perms/server";
import type { KnownAccount } from "@/lib/staff/bulk";
import { createServiceClient } from "@/lib/supabase/server";
import { BulkAccounts, type FreeEmployee } from "./bulk-accounts";

export const dynamic = "force-dynamic";

/** 一次建多人的帳號。規則:lib/staff/bulk.ts(認人)、lib/staff/manage-rules.ts(誰能建誰) */
export default async function BulkAccountsPage() {
  const actor = await tryGetActor();
  if (!actor) redirect("/login");
  if (!(await hasPerm(actor, modPerm("accounts")))) notFound();
  const canManage = actor.role === "office_staff" || actor.role === "owner";

  const admin = createServiceClient();
  const [profiles, users, employees] = await Promise.all([
    admin.from("profiles").select("id, full_name, phone, is_active"),
    admin.auth.admin.listUsers({ page: 1, perPage: 1000 }),
    admin.from("employees").select("id, full_name, role, phone, is_active").order("full_name"),
  ]);
  // 名單讀不到就認不出已經有的人,不能讓人照樣建
  const failed = profiles.error ?? users.error ?? employees.error;
  if (failed) throw new Error(`讀取現在的名單失敗：${failed.message}`);

  const usernameById = new Map((users.data?.users ?? []).map((u) => [u.id, emailToUsername(u.email)]));
  const accounts: KnownAccount[] = (profiles.data ?? []).map((p) => ({
    name: p.full_name as string,
    phone: (p.phone as string | null) ?? null,
    username: usernameById.get(p.id as string) ?? null,
    active: p.is_active !== false,
  }));
  const withAccount = new Set((profiles.data ?? []).map((p) => p.id as string));
  const free: FreeEmployee[] = (employees.data ?? [])
    .filter((e) => !withAccount.has(e.id as string))
    .map((e) => ({
      id: e.id as string,
      name: e.full_name as string,
      role: e.role as string,
      phone: (e.phone as string | null) ?? null,
      active: e.is_active === true,
    }));
  const taken = [...usernameById.values()].filter((u): u is string => u !== null);

  return (
    <div className="mx-auto max-w-5xl">
      <nav className="mb-2 text-sm text-muted-foreground">
        <Link href="/accounts" className="inline-flex min-h-11 items-center hover:text-accent">
          帳號管理
        </Link>
        <span className="mx-1.5">／</span>
        <span>一次建多人</span>
      </nav>
      <h1 className="mb-5 text-2xl font-semibold text-primary md:text-3xl">一次建多人</h1>
      {canManage ? (
        <BulkAccounts accounts={accounts} employees={free} taken={taken} />
      ) : (
        <p className="text-base text-muted-foreground">只有辦公室助理或核定人可以建帳號。</p>
      )}
    </div>
  );
}
