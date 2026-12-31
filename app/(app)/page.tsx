import { redirect } from "next/navigation";
import { tryGetActor } from "@/lib/auth/require-role";
import { homePathWith } from "@/lib/modules";
import { getPerms } from "@/lib/perms/server";

// 角色導向首頁(也是手機加到主畫面後的啟動頁,每次開 App 都會經過):
//   site_supervisor → /home(大圖示首頁)
//   owner          → /dashboard
//   reviewer       → /approvals(加簽清單)
//   field_assistant → /home(大圖示首頁)
//   office_staff   → /dashboard
//   那一頁沒有開給他 → /home(登入的人都開得了)
// 對照表在 lib/modules.ts 的 ROLE_HOME(lib/__tests__/modules.test.ts 釘住上面這張表)。
// 走共用的 tryGetActor(已包 cache,layout 算過就不再查)— 以前這裡自己 getUser() 再撈 profile。
export default async function HomePage() {
  const actor = await tryGetActor();
  if (!actor) redirect("/login");
  redirect(homePathWith(actor.role, await getPerms(actor)));
}
