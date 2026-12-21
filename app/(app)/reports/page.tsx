import Link from "next/link";
import { redirect } from "next/navigation";
import {
  BarChart3,
  FileCog,
  FileWarning,
  History,
  KeyRound,
  ListChecks,
  ShieldCheck,
  MapPin,
  Activity,
  Gauge,
  Clock3,
} from "lucide-react";
import { tryGetActor } from "@/lib/auth/require-role";
import { loadPunchEnabled } from "@/lib/attendance/settings";
import { isSystemAdmin } from "@/lib/monitor/access";

/**
 * /reports 入口頁。提供 4 張 card link:
 *   - 跨案工項累計
 *   - 合約外／未簽約
 *   - 案件進度總覽
 *   - 簽核延遲分析(coming soon)
 *
 * 角色:office_staff / owner / site_supervisor 可進。field_assistant 直接 redirect 回首頁。
 */
export default async function ReportsHomePage() {
  const actor = await tryGetActor();
  if (!actor) redirect("/login");
  if (actor.role === "field_assistant") redirect("/");
  // 卡片跟著各報表頁自己的角色限制走 — 點得到卻被踢回首頁的卡片不要出現
  const isManager = actor.role === "office_staff" || actor.role === "owner";
  const punchOn = await loadPunchEnabled();

  return (
    <div className="mx-auto max-w-7xl">
      <div className="mb-6">
        <h1 className="text-2xl font-semibold text-primary md:text-3xl">報表</h1>
        <p className="mt-1.5 text-base text-muted-foreground">
          跨案件統計、月底盤點、進度總覽 — 協助管理層掌握全公司施工狀況
        </p>
      </div>

      <div className="grid grid-cols-1 gap-4 md:grid-cols-2 xl:grid-cols-3">
        <ReportCard
          href="/reports/work-items"
          title="工項累計（跨案）"
          description="所有案件的工項施工進度，可篩選案件、工項名稱、完成度區間，並下載 Excel"
          icon={<BarChart3 className="size-6" strokeWidth={1.75} />}
        />
        <ReportCard
          href="/reports/unsigned"
          title="合約外／未簽約"
          description="日誌中登記的合約外、未簽約項目清單。月底用來核對追加報價"
          icon={<FileWarning className="size-6" strokeWidth={1.75} />}
        />
        <ReportCard
          href="/reports/cases-overview"
          title="案件進度總覽"
          description="所有案件的進度 %、累計日誌、落後標記。可依進度、開工日期排序"
          icon={<ListChecks className="size-6" strokeWidth={1.75} />}
        />
        {isManager && punchOn && (
          <ReportCard
            href="/reports/today-attendance"
            title="今日打卡儀表板"
            description="每位主任 / 現場人員今天的打卡紅綠燈，還沒打卡的排最上面"
            icon={<Activity className="size-6" strokeWidth={1.75} />}
          />
        )}
        <ReportCard
          href="/reports/attendance"
          title="現場出勤（明細）"
          description={
            isManager
              ? "工地主任、現場人員的 GPS 打卡紀錄。可依日期、案件、人員篩選並下載 Excel"
              : "工地主任、現場人員的 GPS 打卡紀錄。可依日期、案件、人員篩選"
          }
          icon={<MapPin className="size-6" strokeWidth={1.75} />}
        />
        {actor.role !== "site_supervisor" && (
          <ReportCard
            href="/reports/sign-delays"
            title="簽核延遲分析"
            description="本週日誌從填表到核定的工時、哪一關卡最久 — 協助辨識瓶頸"
            icon={<ShieldCheck className="size-6" strokeWidth={1.75} />}
          />
        )}
        {isManager && (
          <>
            {punchOn && (
              <ReportCard
                href="/reports/work-hours"
                title="工時對帳"
                description="打卡配對成工時，對排班算正常／加班／假日時數與遲到缺勤，漏卡列在最上面。算薪水看的是出勤登記，這張只供參考"
                icon={<Clock3 className="size-6" strokeWidth={1.75} />}
              />
            )}
            <ReportCard
              href="/reports/logins"
              title="登入紀錄"
              description="誰在什麼時候、用什麼裝置登入系統。連續失敗會標紅提醒"
              icon={<KeyRound className="size-6" strokeWidth={1.75} />}
            />
            <ReportCard
              href="/reports/audit"
              title="操作紀錄"
              description="人員、工項單價、追加合約的修改與刪除留底 — 誰改了什麼一目了然"
              icon={<History className="size-6" strokeWidth={1.75} />}
            />
            <ReportCard
              href="/reports/regen-pdfs"
              title="PDF 批次重產"
              description="版面修正後（如簽名比例），把已核定日誌的 PDF 整批重新產生"
              icon={<FileCog className="size-6" strokeWidth={1.75} />}
            />
          </>
        )}
        {isSystemAdmin(actor) && (
          <ReportCard
            href="/system"
            title="系統監控"
            description="常用操作、慢請求、錯誤紀錄、登入紀錄 — 只有系統管理者看得到"
            icon={<Gauge className="size-6" strokeWidth={1.75} />}
          />
        )}
      </div>
    </div>
  );
}

function ReportCard({
  href,
  title,
  description,
  icon,
  comingSoon = false,
}: {
  href: string;
  title: string;
  description: string;
  icon: React.ReactNode;
  comingSoon?: boolean;
}) {
  if (comingSoon) {
    return (
      <div className="flex items-start gap-4 rounded-lg border border-dashed border-border bg-card p-5 opacity-70">
        <div className="text-muted-foreground">{icon}</div>
        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-2">
            <h3 className="text-lg font-semibold text-primary">{title}</h3>
            <span className="rounded-full border border-border bg-background px-2 py-0.5 text-[11px] text-muted-foreground">
              即將推出
            </span>
          </div>
          <p className="mt-1.5 text-sm text-muted-foreground">{description}</p>
        </div>
      </div>
    );
  }
  return (
    <Link
      href={href}
      className="group flex items-start gap-4 rounded-lg border border-border bg-card p-5 transition-colors hover:border-accent"
    >
      <div className="text-primary group-hover:text-accent">{icon}</div>
      <div className="min-w-0 flex-1">
        <h3 className="text-lg font-semibold text-primary group-hover:text-accent">
          {title}
        </h3>
        <p className="mt-1.5 text-sm text-muted-foreground">{description}</p>
      </div>
    </Link>
  );
}
