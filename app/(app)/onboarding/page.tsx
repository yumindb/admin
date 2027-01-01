import Link from "next/link";
import { redirect } from "next/navigation";
import { NavCountBadge, type NavCountSource } from "@/components/nav-counts";
import { NextStepHint } from "@/components/next-step-hint";
import { DEFAULT_COMPANY } from "@/lib/companies";
import { todayLocalDate } from "@/lib/daily-log";
import { links } from "@/lib/links";
import { onboardingAccess, type OnboardingAccess } from "@/lib/onboarding/access";
import { loadCurrentDocs, loadOnboardingTodo, loadOnboardings, loadPeople, missingDocs } from "@/lib/onboarding/data";
import { DOC_LABEL, HR_DOC_KINDS, type DocKind } from "@/lib/onboarding/rules";
import { addDays } from "@/lib/payroll/schedule";
import { requirePage } from "@/lib/perms/page";
import { Empty } from "../requests/ui";
import { HireButton } from "./hire-form";
import { PeopleList } from "./people-list";
import { OnboardingCards, insuranceLeft } from "./ui";

export const dynamic = "force-dynamic";

const VIEWS = ["people", "flow", "docs"] as const;
type View = (typeof VIEWS)[number] | "join";

/** 報到:錄取 → 本人填 → 審核 → 核定 → 到職 → 加保;另外有員工資料、流程總覽、報到文件 */
export default async function OnboardingPage({ searchParams }: { searchParams: Promise<{ view?: string }> }) {
  const { actor, opens } = await requirePage("/onboarding");
  const [access, todo, q] = await Promise.all([onboardingAccess(actor), loadOnboardingTodo(actor.id), searchParams]);
  const view: View = (VIEWS as readonly string[]).includes(q.view ?? "") ? (q.view as View) : "join";
  if ((view === "people" || view === "docs") && !access.handle) redirect("/onboarding");
  const today = todayLocalDate();
  const tabs: { key: View; label: string; count: number }[] = [
    { key: "join", label: "報到", count: todo ? todo.review + todo.approve + todo.arrive + todo.insurance : 0 },
    ...(access.handle ? [{ key: "people" as const, label: "員工資料", count: todo?.edits ?? 0 }] : []),
    { key: "flow", label: "流程", count: 0 },
    ...(access.handle ? [{ key: "docs" as const, label: "報到文件", count: 0 }] : []),
  ];

  return (
    <div className="mx-auto max-w-7xl">
      <div className="mb-5 flex flex-wrap items-center justify-between gap-3">
        <h1 className="text-2xl font-semibold text-primary md:text-3xl">報到與員工資料</h1>
        {view === "join" && (
          <HireButton
            today={today}
            initial={{
              name: "",
              company: DEFAULT_COMPANY,
              unit: "",
              title: "",
              jobRole: "field_assistant",
              rank: "staff",
              employmentType: "daily",
              phone: "",
              planOn: addDays(today, 7),
            }}
          />
        )}
      </div>
      <nav className="mb-6 flex gap-1 overflow-x-auto border-b border-border" aria-label="報到的分頁">
        {tabs.map((t) => (
          <Link
            key={t.key}
            href={t.key === "join" ? "/onboarding" : `/onboarding?view=${t.key}`}
            aria-current={t.key === view ? "page" : undefined}
            className={`inline-flex min-h-11 items-center gap-2 whitespace-nowrap border-b-2 px-4 text-sm ${
              t.key === view ? "border-accent font-semibold text-primary" : "border-transparent text-muted-foreground hover:text-foreground"
            }`}
          >
            {t.label}
            {t.count > 0 && (
              <span
                aria-label={`${t.count} 件要處理`}
                className="inline-flex min-w-5 items-center justify-center rounded-full bg-destructive px-1.5 text-xs font-semibold tabular-nums text-white"
              >
                {t.count}
              </span>
            )}
          </Link>
        ))}
      </nav>
      {view === "join" && <Joining access={access} today={today} />}
      {view === "people" && <PeopleList people={await loadPeople()} />}
      {view === "flow" && <Flow opens={opens} />}
      {view === "docs" && <Docs />}
    </div>
  );
}

async function Joining({ access, today }: { access: OnboardingAccess; today: string }) {
  const [{ list, missing }, docs] = await Promise.all([loadOnboardings(), loadCurrentDocs()]);
  if (missing) return <Empty title="報到還沒啟用" text="資料庫更新後就可以用" />;
  const lacking = [...new Set([...missingDocs(docs, "daily"), ...missingDocs(docs, "monthly")])];
  const left = list.filter((l) => insuranceLeft(l, today).length > 0);
  const mine = list.filter(
    (l) =>
      (l.status === "review" && access.review) ||
      (l.status === "approve" && access.approve) ||
      (access.handle && ((l.status === "arrive" && l.plan_on <= today) || left.includes(l))),
  );
  const open = list.filter((l) => !mine.includes(l) && ((l.status !== "done" && l.status !== "no_show") || left.includes(l)));
  const ended = list.filter((l) => !mine.includes(l) && !open.includes(l));
  const groups = [
    { title: "待我處理", list: mine, highlight: true },
    { title: "報到中", list: open },
  ].filter((g) => g.list.length > 0);
  return (
    <div className="space-y-9">
      {lacking.length > 0 && (
        <NextStepHint title={`還沒放上：${lacking.map((k) => DOC_LABEL[k]).join("、")}`}>新人報到時要看完、簽名。會計先到「報到文件」放上來，才能產生連結。</NextStepHint>
      )}
      {groups.length === 0 && ended.length === 0 && <Empty title="目前沒有人在報到" text="錄取了就按「新增錄取」，把連結傳給新人用手機填" />}
      {groups.map((g) => (
        <section key={g.title}>
          <h2 className="mb-3 text-lg font-semibold text-primary">
            {g.title}
            <span className="ml-2 text-sm font-normal tabular-nums text-muted-foreground">{g.list.length} 人</span>
          </h2>
          <OnboardingCards list={g.list} today={today} highlight={g.highlight} />
        </section>
      ))}
      {ended.length > 0 && (
        <details open={groups.length === 0}>
          <summary className="flex min-h-11 cursor-pointer items-center text-sm text-muted-foreground hover:text-foreground">
            已結束的 {ended.length} 人
          </summary>
          <div className="mt-2">
            <OnboardingCards list={ended} today={today} />
          </div>
        </details>
      )}
    </div>
  );
}

type Step = { title: string; text: string; path: string; badge?: NavCountSource };
const STEPS: readonly Step[] = [
  { title: "錄取", text: "填錄取資料，產生連結傳給新人", path: "/onboarding" },
  { title: "線上報到", text: "本人用手機填資料、傳證件、看文件簽名", path: "/onboarding" },
  { title: "公司審核", text: "協理審核、核薪，核定人核定後開帳號", path: "/onboarding", badge: "onboarding" },
  { title: "到職", text: "人來了按確認到職，當天辦勞保加保", path: "/onboarding" },
  { title: "排班、打卡", text: "上下班打卡，沒打到的申請補打卡", path: "/attendance" },
  { title: "出工與薪水", text: "主管每天核對出工，會計月底結算", path: "/day-check", badge: "dayCheck" },
  { title: "請假、加班、津貼、預支", text: "本人申請，一關一關簽", path: "/leaves", badge: "leaves" },
  { title: "離職", text: "簽收、移交、退保、結清", path: "/leaving", badge: "leaving" },
];

/** 一個人從錄取到離職的八步;點得進去的才是連結 */
function Flow({ opens }: { opens: (path: string) => boolean }) {
  return (
    <ol className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">
      {STEPS.map((s, i) => {
        const body = (
          <>
            <span className="flex items-center justify-between gap-2">
              <span className="text-2xl font-semibold tabular-nums text-copper">{i + 1}</span>
              {s.badge && opens(s.path) && <NavCountBadge source={s.badge} label="待處理" />}
            </span>
            <span className="mt-1 block text-base font-semibold text-primary">{s.title}</span>
            <span className="mt-1 block text-sm text-muted-foreground">{s.text}</span>
          </>
        );
        const box = "block h-full rounded-lg border border-border bg-card p-4";
        return (
          <li key={s.title}>
            {opens(s.path) ? (
              <Link href={s.path} className={`${box} hover:border-accent`}>
                {body}
              </Link>
            ) : (
              <div className={box}>{body}</div>
            )}
          </li>
        );
      })}
    </ol>
  );
}

async function Docs() {
  const docs = await loadCurrentDocs();
  const kinds: DocKind[] = [...HR_DOC_KINDS, "handbook"];
  return (
    <div>
      <p className="mb-3 text-sm text-muted-foreground">新人報到時要看完、簽名的文件。改了之後報到的人才會看到新的，簽過的留原來那一版。</p>
      <ul className="divide-y divide-divider rounded-lg border border-border bg-card">
        {kinds.map((k) => (
          <li key={k} className="flex flex-wrap items-center gap-x-4 gap-y-1 px-4 py-3">
            <span className="min-w-48 flex-1 text-base font-medium text-foreground">{DOC_LABEL[k]}</span>
            <span className={`text-sm tabular-nums ${docs.has(k) ? "text-muted-foreground" : "text-destructive"}`}>
              {docs.has(k) ? `${docs.get(k)!.version.replaceAll("-", "/")} 版` : "還沒放上"}
            </span>
            <Link
              href={k === "handbook" ? "/certs?view=handbook" : links.hrDocument(k)}
              className="inline-flex h-11 items-center rounded-md border border-border px-5 text-sm text-primary hover:border-copper"
            >
              {docs.has(k) ? "看內容、修改" : "放上"}
            </Link>
          </li>
        ))}
      </ul>
    </div>
  );
}
