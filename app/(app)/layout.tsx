import Image from "next/image";
import Link from "next/link";
import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { createClient } from "@/lib/supabase/server";
import { tryGetActor } from "@/lib/auth/require-role";
import { AllModulesButton } from "@/components/all-modules-button";
import { BottomTabNav } from "@/components/bottom-tab-nav";
import { DesktopNav, ZoneSubNav } from "@/components/desktop-nav";
import { SideMenu, SideMenuBar } from "@/components/side-menu";
import { LogoutButton } from "@/components/logout-button";
import { NavCountsProvider } from "@/components/nav-counts";
import { RouteProgress } from "@/components/route-progress";
import { RoleWelcomeCard } from "@/components/role-welcome-card";
import { BlockedMessageReporter } from "@/components/blocked-message-reporter";
import { ChangelogButton } from "@/components/changelog-button";
import { FeedbackButton } from "@/components/feedback-button";
import { logoutAction } from "../login/actions";
import { CURRENT_VERSION, changelogFor, changelogMark } from "@/lib/changelog/view";
import { getCompanyShort } from "@/lib/companies";
import { emailToUsername } from "@/lib/auth/username";
import { countUnreadMessages } from "@/lib/notifications/messages";
import { STAGE_FOR_ROLE } from "@/lib/approvals/stages";
import { feedbackEnabled } from "@/lib/monitor/feedback";
import { currentTestAccount } from "@/lib/test-accounts";
import { TestAccountBar } from "@/components/test-account-bar";
import { todayLocalDate } from "@/lib/daily-log";
import { splitDelegations } from "@/lib/leave-proxy";
import { loadMyDelegations } from "@/lib/logs/proxy";
import { ALL_MODULES_PATH, ALL_MODULES_TITLE, HOME_TITLE, usesTileHome } from "@/lib/modules";
import { buildNav } from "@/lib/nav";
import { SIDE_MENU_COOKIE } from "@/lib/nav-locate";
import { getPerms } from "@/lib/perms/server";
import { loadPunchEnabled } from "@/lib/attendance/settings";
import { loadWaitingIds } from "@/lib/overtime/data";
import { loadWaitingRequestIds } from "@/lib/requests/data";
import { loadWaitingLeaveIds } from "@/lib/leaves/data";
import { loadWaitingLeavingIds } from "@/lib/leaving/data";
import { loadOnboardingTodo, onboardingTodoCount } from "@/lib/onboarding/data";
import { certTodoCount, loadCertTodo } from "@/lib/certs/data";
import { loadGradeTodo } from "@/lib/payroll/grades-data";
import { loadDayCheckTodo } from "@/lib/day-check/data";

const ROLE_LABEL: Record<string, string> = {
  office_staff: "辦公室助理",
  site_supervisor: "工地主任",
  owner: "核定人",
  reviewer: "審閱人",
  field_assistant: "現場人員",
};

export default async function AppLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  // actor 走 require-role 的 cache() 版本 — 同一個 request 內 layout 與 page
  // 共用同一次 auth 驗證 + profile 查詢,不會各查一遍。
  const actor = await tryGetActor();
  if (!actor) {
    redirect("/login");
  }

  const supabase = await createClient();
  const fullName = actor.fullName ?? emailToUsername(actor.email ?? undefined) ?? "未命名使用者";
  const roleLabel = ROLE_LABEL[actor.role] ?? actor.role;
  const company = getCompanyShort(actor.company ?? "裕民");
  const testAccount = currentTestAccount(actor.email);

  // 幾個 badge 彼此無關 — 平行跑,不要排隊等對方
  const stage = STAGE_FOR_ROLE[actor.role] ?? null;

  const approvalsCountPromise = stage
    ? supabase
        .from("daily_logs")
        .select("id", { count: "exact", head: true })
        .eq("status", "submitted")
        .eq("current_stage", stage)
    : null;

  // 輪到這個人簽的假單(會計還要判定假別)。直屬主管、協理、會計是登記的人,跟帳號角色無關
  const leavesPromise = loadWaitingLeaveIds(actor.id);
  // 輪到這個人簽的加班單:直屬主管、協理是在人員管理登記的,跟帳號角色無關 → 每個人都查(只掃簽核中的幾張)
  const overtimePromise = loadWaitingIds(actor.id);
  // 預支、津貼也一樣:會計、協理是登記的人
  const requestsPromise = loadWaitingRequestIds(actor.id);
  // 離職單只給辦公室這邊的人,工地的帳號不查
  const leavingPromise =
    actor.role === "field_assistant" || actor.role === "site_supervisor" ? [] : loadWaitingLeavingIds(actor.id);

  // 請假代理人(現場人員,migration-2.43):代理期間(含補寫寬限)導覽列多一個「代理日誌」。
  // loadMyDelegations 包了 cache(),頁面上的代理卡片同一個 request 不會再查一次;
  // 只有現場人員會查,migration 沒跑時回空陣列。
  const proxyActivePromise =
    actor.role === "field_assistant"
      ? loadMyDelegations(actor.id).then(
          (list) => splitDelegations(list, todayLocalDate()).active.length > 0,
        )
      : Promise.resolve(false);

  const [approvalsRes, leaveIds, overtimeIds, requestIds, leavingIds, certTodo, gradesBadge, dayCheckBadge, onboardingTodo, unreadMessages, proxyActive, perms, punchOn] = await Promise.all([
    approvalsCountPromise,
    leavesPromise,
    overtimePromise,
    requestsPromise,
    leavingPromise,
    // 自己的證照、守則,加上等會計確認的(同一個 request 裡,打卡頁、我的資料共用)
    loadCertTodo(actor.id),
    // 等核定的職等:只有核定人會查
    loadGradeTodo(actor),
    // 出工核對:有這個功能的人才查(領班登記成直屬主管就會有)
    getPerms(actor).then((p) => (p.has("mod.day-check") ? loadDayCheckTodo(actor.id) : 0)),
    getPerms(actor).then((p) => (p.has("mod.onboarding") ? loadOnboardingTodo(actor.id) : null)),
    // 站內消息未讀數(2026-08:簽核意見要在 App 裡看得到)。
    // partial index (profile_id) where read_at is null,查詢很輕;
    // migration-2.33 還沒跑時回 0,不會讓整個 layout 掛掉。
    countUnreadMessages(supabase, actor.id),
    proxyActivePromise,
    // 有效權限 = 角色預設 + 個人開通 / 關閉(一個主鍵查詢,跟上面幾個同時跑;
    // migration-2.48 沒跑時退回角色預設)。頁面再呼叫 getPerms / hasPayrollAccess 是 cache 命中。
    getPerms(actor),
    // 打卡功能的開關(一個主鍵查詢,跟上面同時跑)
    loadPunchEnabled(),
  ]);
  const approvalsBadge = approvalsRes?.count ?? 0;
  const leavesBadge = leaveIds.length;
  const overtimeBadge = overtimeIds.length;
  const requestsBadge = requestIds.length;
  const leavingBadge = leavingIds.length;
  const onboardingBadge = onboardingTodoCount(onboardingTodo);
  const certsBadge = certTodoCount(certTodo);

  // 導覽列內容集中在 lib/nav.ts(有基準測試釘住每個角色的輸出)
  // 電腦:上層分區 + 下層這一區的頁;手機:常用 4 格 + 全部
  const { zones, flat, mobileTabs } = buildNav({
    role: actor.role,
    perms,
    approvalsBadge,
    leavesBadge,
    overtimeBadge,
    requestsBadge,
    leavingBadge,
    onboardingBadge,
    certsBadge,
    gradesBadge,
    dayCheckBadge,
    proxyActive,
    punchOn,
  });

  const sideMenuClosed = (await cookies()).get(SIDE_MENU_COOKIE)?.value === "closed";

  return (
    // flex-1(不是 min-h-screen):<body> 已經至少一個視窗高,上面有環境色條(測試站)時
    // 這一層只佔剩下的高度,不會每一頁都多出色條那一截的捲動
    <div className="flex flex-1 flex-col">
      <RouteProgress />
      {/* 測試站:測試帳號之間切換身分 */}
      {testAccount && <TestAccountBar current={testAccount.username} />}
      <header className="border-b border-border bg-primary text-primary-foreground print:hidden">
        <div className="flex h-16 items-center justify-between gap-4 px-4 md:px-6 lg:px-8">
          <div className="flex min-w-0 items-center gap-5 lg:gap-7">
            <Link
              href="/"
              className="flex shrink-0 items-center gap-3 text-lg font-semibold tracking-wider"
            >
              <Image
                src="/yumin-badge.svg"
                alt=""
                width={24}
                height={34}
                priority
                className="h-8 w-auto"
              />
              {/* 平板(md)只放徽章;lg 起「裕民工務」;xl 起才是全名 — 把寬度讓給導覽項目 */}
              <span className="hidden whitespace-nowrap lg:inline">
                裕民工務<span className="hidden xl:inline"> 管理系統</span>
              </span>
            </Link>
            {zones.length > 0 && <DesktopNav zones={zones} flat={flat} />}
          </div>

          <div className="flex shrink-0 items-center gap-3 text-sm lg:gap-4">
            {/* 全部功能 — 電腦 / 平板的入口(手機在底部最後一格「全部」) */}
            <AllModulesButton href={ALL_MODULES_PATH} label={usesTileHome(actor.role) ? HOME_TITLE : ALL_MODULES_TITLE} />
            {/* 消息 — 簽核意見 / 退回原因的站內通道(不需綁 LINE)。
                全角色、手機桌機都放這顆:業主 2026-08「底下的人不會跳通知出來」
                的解法就是這個紅點。有未讀時鈴鐺會閃。 */}
            <Link
              href="/messages"
              aria-label={
                unreadMessages > 0 ? `消息（${unreadMessages} 則未讀）` : "消息"
              }
              title="消息"
              className="relative inline-flex size-9 items-center justify-center rounded-full border border-copper/40 text-secondary transition-colors hover:bg-white/5"
            >
              <svg
                width="18"
                height="18"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="2"
                strokeLinecap="round"
                strokeLinejoin="round"
                aria-hidden
                className={unreadMessages > 0 ? "animate-pulse" : undefined}
              >
                <path d="M18 8A6 6 0 0 0 6 8c0 7-3 9-3 9h18s-3-2-3-9" />
                <path d="M13.73 21a2 2 0 0 1-3.46 0" />
              </svg>
              {unreadMessages > 0 && (
                <span className="absolute -right-1 -top-1 inline-flex min-w-[1.15rem] items-center justify-center rounded-full bg-destructive px-1 text-[11px] font-semibold tabular-nums leading-[1.15rem] text-white">
                  {unreadMessages > 99 ? "99+" : unreadMessages}
                </span>
              )}
            </Link>
            {/* 使用說明 — 全角色、全裝置都看得到的求助入口(公開靜態頁,開新分頁) */}
            <a
              href="/manual.html"
              target="_blank"
              rel="noopener"
              aria-label="使用說明"
              title="使用說明"
              className="inline-flex size-9 items-center justify-center rounded-full border border-copper/40 text-secondary transition-colors hover:bg-white/5"
            >
              <svg
                width="18"
                height="18"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="2"
                strokeLinecap="round"
                strokeLinejoin="round"
                aria-hidden
              >
                <circle cx="12" cy="12" r="10" />
                <path d="M9.1 9a3 3 0 0 1 5.8 1c0 2-3 3-3 3" />
                <line x1="12" y1="17" x2="12.01" y2="17" />
              </svg>
            </a>
            <Link
              href="/account"
              className="hidden text-right xl:block hover:opacity-90"
              title="我的帳號 / 修改密碼"
            >
              <div className="text-base text-secondary underline-offset-4 hover:underline">
                {fullName}
              </div>
              <div className="text-sm text-copper">
                {company} · {roleLabel}
              </div>
            </Link>
            {/* 小頭像連結 — 點開到 /account 改密碼 / 看身份。
                xl 以上由上面的姓名 / 公司那塊負責,所以這顆 xl:hidden(手機、平板、小筆電都用它)。 */}
            <Link
              href="/account"
              aria-label="我的帳號"
              title={`我的帳號：${fullName}（${company} · ${roleLabel}）`}
              className="inline-flex size-9 items-center justify-center rounded-full border border-copper/40 text-secondary transition-colors hover:bg-white/5 xl:hidden"
            >
              <svg
                width="18"
                height="18"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="2"
                strokeLinecap="round"
                strokeLinejoin="round"
                aria-hidden
              >
                <path d="M20 21v-2a4 4 0 0 0-4-4H8a4 4 0 0 0-4 4v2" />
                <circle cx="12" cy="7" r="4" />
              </svg>
            </Link>
            <form action={logoutAction}>
              <LogoutButton />
            </form>
          </div>
        </div>
      </header>
      {/* 第二層:目前這一區的頁(頁數少的角色與不在任何一區的頁面不出現)。
          頁多的分區(人事、財務)改用左側選單,手機是一行「換頁」 */}
      <ZoneSubNav zones={zones} flat={flat} />
      <SideMenuBar zones={zones} flat={flat} />

      <div className="flex flex-1">
        <SideMenu zones={zones} flat={flat} defaultCollapsed={sideMenuClosed} />
        <div className="flex min-w-0 flex-1 flex-col">
          <main className="flex-1 px-4 pt-6 pb-8 md:px-8 md:py-10 lg:px-12">
            {/* 上面算好的三個待辦數字往下傳:頁面要顯示同一個數字時不用再查一次(全部功能頁的卡片) */}
            <NavCountsProvider
              value={{
                approvals: approvalsBadge,
                leaves: leavesBadge,
                overtime: overtimeBadge,
                requests: requestsBadge,
                leaving: leavingBadge,
                onboarding: onboardingBadge,
                certs: certsBadge,
                grades: gradesBadge,
                dayCheck: dayCheckBadge,
                messages: unreadMessages,
              }}
            >
              {children}
            </NavCountsProvider>
          </main>

          {/* 版次紀錄 — 每一頁最下面的版號,點開看每次調整了什麼(內容 lib/changelog/notes.ts)。
              靠左:右下角是「新增日誌 / 新增回報」的圓鈕;手機往上讓出底部分頁列的高度 */}
          <footer className="px-4 pb-[calc(5rem+env(safe-area-inset-bottom))] md:px-8 md:pb-4 lg:px-12 print:hidden">
            <ChangelogButton
              version={CURRENT_VERSION}
              mark={changelogMark(changelogFor(actor.role, { testSite: feedbackEnabled() }))}
              accountId={actor.id}
            />
          </footer>
        </div>
      </div>

      <BottomTabNav tabs={mobileTabs} />

      {/* 首次登入依角色彈一次「最基本要做的事」小卡(依帳號記憶,可選以後不再顯示) */}
      <RoleWelcomeCard punchOn={punchOn} role={actor.role} fullName={fullName} userId={actor.id} />

      {/* 使用足跡:畫面跳出錯誤 / 警告提示時記一筆(不畫任何東西;lib/monitor/blocked.ts) */}
      <BlockedMessageReporter />
      {/* 「回報問題」只在連到測試站資料庫時出現 */}
      {feedbackEnabled() && <FeedbackButton />}
    </div>
  );
}
