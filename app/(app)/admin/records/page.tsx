import { AdminHeader, LinkList, openLinks, requireAdminConsole, type LinkItem } from "../admin-ui";

export const dynamic = "force-dynamic";

/** /admin/records — 已經有的各種紀錄頁集中在這裡找;看得到哪些照每一頁原本的規則 */
const RECORDS: LinkItem[] = [
  { path: "/reports/logins", title: "登入紀錄", desc: "誰在什麼時候登入、有沒有連續輸入錯誤密碼" },
  { path: "/reports/audit", title: "操作紀錄", desc: "人員、單價、合約的每一次修改與刪除，保留一年" },
  { path: "/system/timeline", title: "使用足跡", desc: "某個人某一天看了哪些頁、按了什麼、卡在哪裡" },
  { path: "/system/feedback", title: "問題回報", desc: "大家從畫面右側送出的問題" },
  { path: "/system/usage", title: "常用操作", desc: "哪些頁面與按鈕最常用" },
  { path: "/system/slow", title: "慢請求", desc: "哪些頁面打開比較慢" },
  { path: "/system/errors", title: "錯誤紀錄", desc: "系統出過的錯" },
];

export default async function AdminRecordsPage() {
  const { actor, systemAdmin } = await requireAdminConsole();
  return (
    <div className="mx-auto max-w-7xl">
      <AdminHeader active="records" systemAdmin={systemAdmin} />
      <LinkList items={openLinks(RECORDS, actor, systemAdmin)} />
    </div>
  );
}
