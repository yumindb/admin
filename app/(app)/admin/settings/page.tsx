import { loadPunchEnabled } from "@/lib/attendance/settings";
import { AdminHeader, LinkList, openLinks, requireAdminConsole, type LinkItem } from "../admin-ui";
import { PunchSwitch } from "./punch-switch";

export const dynamic = "force-dynamic";

/**
 * /admin/settings — 全公司共用的設定集中在這裡找。設定本身留在各功能的頁面(只有一個地方改)。
 * 新的設定頁做好之後在這裡加一行;lib/modules.ts 還沒登記的頁不會出現。
 */
const SETTINGS: LinkItem[] = [
  { path: "/admin/settings/places", title: "固定打卡地點", desc: "辦公室、倉庫這種不是工地的地方，打卡時可以直接選" },
  { path: "/dashboard/reminders", title: "提醒天數", desc: "日誌、退件、案件幾天沒處理要提醒，進度落後多少算落後" },
  { path: "/payroll/settings", title: "薪資規則", desc: "月薪換算、加班倍率、結算週期" },
  { path: "/payroll/holidays", title: "假日行事曆", desc: "國定假日與補班日" },
  { path: "/schedule/templates", title: "班別範本", desc: "排班用的上下班時間" },
];

export default async function AdminSettingsPage() {
  const { actor, systemAdmin } = await requireAdminConsole();
  const punchOn = await loadPunchEnabled();
  return (
    <div className="mx-auto max-w-7xl">
      <AdminHeader active="settings" />
      <h2 className="mb-3 text-lg font-semibold text-primary">功能開關</h2>
      <PunchSwitch enabled={punchOn} />
      <h2 className="mb-3 mt-8 text-lg font-semibold text-primary">各項設定</h2>
      <LinkList items={openLinks(SETTINGS, actor, systemAdmin)} />
    </div>
  );
}
