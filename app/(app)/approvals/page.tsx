import { redirect } from "next/navigation";
import { CheckCircle2 } from "lucide-react";
import { createClient } from "@/lib/supabase/server";
import { tryGetActor } from "@/lib/auth/require-role";
import { getSignedUrl } from "@/lib/supabase/storage";
import { STAGE_FOR_ROLE } from "@/lib/approvals/stages";
import { findEndorsedLogIds } from "@/lib/approvals/review-stage";
import { NextStepHint } from "@/components/next-step-hint";
import { loadAlertThresholds } from "@/lib/alerts/settings";
import { BatchApprovalsList } from "./batch-actions";
import { EndorseList } from "./endorse-list";
import type { ApprovalStage, DailyLog, UserRole } from "@/lib/types";
import { labelProxyFillers } from "@/lib/logs/proxy";

type LogRow = DailyLog & {
  cases: { name: string; code: string | null } | null;
  profiles: { full_name: string } | null;
};

const PAGE_COPY: Record<
  ApprovalStage,
  { title: string; subtitle: string; emptyHint: string }
> = {
  fill: {
    title: "草稿",
    subtitle: "尚未送出的日誌",
    emptyHint: "目前沒有草稿",
  },
  review: {
    // 審閱人不走這張表(見下方 reviewer 分支),留著只為型別完整
    title: "加簽",
    subtitle: "辦公室審核通過的日誌，想簽就簽",
    emptyHint: "辦公室助理審核後會出現在這裡",
  },
  audit: {
    title: "待審核",
    subtitle: "工地主任送出的日誌等你審核文件完整性",
    emptyHint: "工地主任送出日誌後會出現在這裡",
  },
  approve: {
    title: "待核定",
    subtitle: "前面關卡通過的日誌等你最後核定",
    emptyHint: "辦公室助理審核（或審閱人審閱）後會出現在這裡",
  },
};

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export default async function ApprovalsPage({
  searchParams,
}: {
  searchParams: Promise<{ select?: string }>;
}) {
  const supabase = await createClient();
  // layout 已載過(cache 命中),不重打 auth server
  const actor = await tryGetActor();
  if (!actor) redirect("/login");

  const role = actor.role as UserRole;

  // 審閱人:加簽不是關卡(2026-09-13)。列「辦公室審核已通過、這一輪我還沒加簽」的日誌,
  // 最近的在前;簽不簽隨意,所以沒有紅色待辦數字。
  if (role === "reviewer") {
    const { data } = await supabase
      .from("daily_logs")
      .select("*, cases(name, code), profiles!daily_logs_supervisor_id_fkey(full_name)")
      .or("status.eq.approved,and(status.eq.submitted,current_stage.eq.approve)")
      .order("log_date", { ascending: false })
      .order("submitted_at", { ascending: false })
      .limit(100);
    // 代理日誌的填表人顯示「王小明（代理 陳主任）」(migration-2.43)
    const candidates = await labelProxyFillers((data ?? []) as LogRow[]);
    const endorsed = await findEndorsedLogIds(
      supabase,
      actor.id,
      candidates.map((l) => ({ id: l.id, submitted_at: l.submitted_at ?? null })),
    );
    const list = candidates.filter((l) => !endorsed.has(l.id));
    return <EndorseList logs={list} />;
  }

  const stage = STAGE_FOR_ROLE[role];
  if (!stage) redirect("/logs");

  // ?select=id,id… — AI 問答整理好要批簽的那幾份,進來先勾好(links.approvalsPreselect)
  const { select } = await searchParams;
  const preselect = (select ?? "")
    .split(",")
    .map((s) => s.trim())
    .filter((s) => UUID_RE.test(s))
    .slice(0, 100);

  const query = supabase
    .from("daily_logs")
    .select("*, cases(name, code), profiles!daily_logs_supervisor_id_fkey(full_name)")
    .eq("status", "submitted")
    .eq("current_stage", stage)
    .order("submitted_at", { ascending: true });

  // 待簽清單與簽名圖章互不相干 — 一起發,不要讓 owner 多等一趟 storage 簽章。
  // 簽名圖章(owner 先試用):批簽 modal 用。6h TTL 蓋掉整段簽核時間
  const [pendingRes, stampUrl, limits] = await Promise.all([
    query,
    role === "owner"
      ? getSignedUrl("signatures", `${actor.id}/stamp.png`, 6 * 60 * 60)
      : Promise.resolve(null),
    loadAlertThresholds(supabase),
  ]);
  // 代理日誌的填表人顯示「王小明（代理 陳主任）」(migration-2.43)
  const list = await labelProxyFillers((pendingRes.data ?? []) as LogRow[]);
  // 「經助理修改」— 核定前值得知道這份被辦公室動過(業主 2026-08 要求)
  const officeEditedIds: string[] = [];
  if (list.length > 0) {
    const { data: officeEdits } = await supabase
      .from("daily_log_revisions")
      .select("log_id")
      .eq("editor_role", "office_staff")
      .in(
        "log_id",
        list.map((l) => l.id),
      );
    for (const r of (officeEdits ?? []) as { log_id: string }[]) {
      if (!officeEditedIds.includes(r.log_id)) officeEditedIds.push(r.log_id);
    }
  }

  const copy = PAGE_COPY[stage];

  return (
    <div className="mx-auto max-w-5xl">
      <div className="mb-8">
        <div className="flex items-center gap-3">
          <h1 className="text-2xl font-semibold text-primary md:text-3xl">
            {copy.title}
          </h1>
          {list.length > 0 && (
            <span
              aria-label={`待簽 ${list.length} 份`}
              className="inline-flex min-w-[2.5rem] items-center justify-center rounded-full bg-destructive px-2.5 py-0.5 text-sm font-semibold tabular-nums text-white"
            >
              待簽 {list.length}
            </span>
          )}
        </div>
        <p className="mt-1.5 text-base text-muted-foreground">{copy.subtitle}</p>
      </div>

      <div className="mb-6">
        <NextStepHint tone="muted">
          流程：填表（工地主任） → 審核（辦公室助理） → 核定（核定人）。
          每關退回都會回到「我的日誌」讓主任修正後重送。
          {(role === "office_staff" || role === "owner") &&
            "小地方不用退回 —— 每張卡片下方的「直接修改這份」可以當場改，改動會留前後對照紀錄。"}
          {stage === "approve" && "你簽完這份就完成核定並自動產生 PDF。審閱人的加簽只在系統裡，不影響你這關。"}
        </NextStepHint>
      </div>

      {!list.length ? (
        <div className="space-y-4">
          <div className="flex flex-col items-center justify-center rounded-lg border border-dashed border-border bg-card px-6 py-20 text-center">
            <CheckCircle2
              className="mb-3 size-14 text-border"
              strokeWidth={1.5}
              aria-hidden
            />
            <p className="text-base text-foreground">沒有待處理的日誌</p>
            <p className="mt-1.5 text-sm text-muted-foreground">{copy.emptyHint}</p>
          </div>
          {role === "owner" && (
            <NextStepHint tone="success">
              全部簽完，辛苦了。新日誌進來會在 LINE 通知（待開通）。
            </NextStepHint>
          )}
        </div>
      ) : (
        <BatchApprovalsList
          logs={list}
          stage={stage}
          role={role!}
          stampUrl={stampUrl}
          accountId={actor.id}
          stuckDays={{ reject: limits.force_reject_days, remove: limits.force_delete_days }}
          officeEditedIds={officeEditedIds}
          initialSelected={preselect.filter((id) => list.some((l) => l.id === id))}
        />
      )}
    </div>
  );
}
