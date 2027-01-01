import Link from "next/link";
import { DetailDiff } from "@/components/detail-diff";
import { todayLocalDate } from "@/lib/daily-log";
import { loadDetails, loadEdits } from "@/lib/onboarding/data";
import { diffLines } from "@/lib/onboarding/diff";
import { FILES, type FileKey } from "@/lib/onboarding/rules";
import { unseal } from "@/lib/onboarding/seal";
import { requirePage } from "@/lib/perms/page";
import { createServiceClient } from "@/lib/supabase/server";
import { Card, Row } from "../../onboarding/rows";
import { PlainCard } from "../../onboarding/plain-rows";
import { Empty, dayText } from "../../requests/ui";
import { ProfileForm } from "./profile-form";
import { Withdraw } from "./withdraw";

export const dynamic = "force-dynamic";

/** 本人的基本資料:看得到自己填的全部;要改就送出,會計確認才生效 */
export default async function MyProfilePage({ searchParams }: { searchParams: Promise<{ edit?: string }> }) {
  const { actor } = await requirePage("/me/profile");
  const [{ data: me }, { details, missing }, edits, q] = await Promise.all([
    createServiceClient().from("employees").select("phone").eq("id", actor.id).eq("is_active", true).maybeSingle(),
    loadDetails(actor.id),
    loadEdits(actor.id, 1),
    searchParams,
  ]);
  const last = edits[0] ?? null;
  const waiting = last?.status === "review" ? last : null;
  const [secret, next, old] = await Promise.all([unseal(details?.secret), unseal(waiting?.next_secret), unseal(waiting?.old_secret)]);
  const editing = !waiting && (details === null || q.edit === "1");

  return (
    <div className="mx-auto max-w-3xl">
      <nav className="mb-3 text-sm text-muted-foreground">
        <Link href="/me" className="hover:text-accent">
          我的資料
        </Link>
        <span className="mx-1.5">／</span>
        {editing && details ? (
          <>
            <Link href="/me/profile" className="hover:text-accent">
              基本資料
            </Link>
            <span className="mx-1.5">／</span>
            <span>更新</span>
          </>
        ) : (
          <span>基本資料</span>
        )}
      </nav>
      <div className="mb-5 flex flex-wrap items-center justify-between gap-3">
        <h1 className="text-2xl font-semibold text-primary md:text-3xl">{editing && details ? "更新基本資料" : "基本資料"}</h1>
        {details && !editing && !waiting && (
          <Link href="/me/profile?edit=1" className="inline-flex h-11 items-center rounded-md bg-primary px-5 text-sm font-semibold text-primary-foreground hover:bg-primary/90">
            更新資料
          </Link>
        )}
      </div>
      {missing ? (
        <Empty title="基本資料還沒啟用" text="資料庫更新後就可以用" />
      ) : !me ? (
        <Empty title="你的帳號不在員工名冊裡，請辦公室先到「人員管理」加上" />
      ) : (
        <>
          {last?.status === "rejected" && (
            <div className="mb-6 rounded-md border border-border border-l-4 border-l-destructive bg-card px-4 py-3">
              <p className="text-sm font-medium text-destructive">{dayText(last.submitted_on)} 送的更新被退回</p>
              <p className="mt-0.5 text-base">{last.reason}</p>
            </div>
          )}
          {waiting && (
            <section className="mb-8 rounded-lg border border-border border-l-4 border-l-warning bg-card p-5">
              <h2 className="text-lg font-semibold text-primary">等會計確認</h2>
              <p className="text-sm tabular-nums text-muted-foreground">{dayText(waiting.submitted_on)} 送出，確認後才會換成新的</p>
              <DetailDiff lines={diffLines(waiting, next, old)} />
              {Object.keys(waiting.files).length > 0 && (
                <p className="text-sm text-muted-foreground">
                  附了{(Object.keys(waiting.files) as FileKey[]).map((k) => FILES[k]).join("、")}
                </p>
              )}
              <Withdraw />
            </section>
          )}
          {editing ? (
            <ProfileForm first={details === null} today={todayLocalDate()} now={{ ...details?.form, ...secret, phone: details?.form.phone ?? me.phone ?? "" }} />
          ) : (
            details && (
              <div className="space-y-8">
                <PlainCard v={details.form} title="聯絡方式" />
                <Card title="證件、帳戶、健康">
                  <Row label="身分證號碼">{secret.idno}</Row>
                  <Row label="薪水帳戶">{[secret.bank, secret.account].filter(Boolean).join(" ")}</Row>
                  <Row label="血型">{secret.blood}</Row>
                  <Row label="重大疾病">{[secret.ill, secret.ill_note].filter(Boolean).join("：")}</Row>
                </Card>
                <p className="text-sm text-muted-foreground">姓名、身分證號碼、生日、學歷要改，拿證件找會計。</p>
              </div>
            )
          )}
        </>
      )}
    </div>
  );
}
