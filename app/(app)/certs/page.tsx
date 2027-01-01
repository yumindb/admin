import Link from "next/link";
import { redirect } from "next/navigation";
import { PrintButton } from "@/components/print-button";
import { certAccess } from "@/lib/certs/access";
import {
  loadAllCerts,
  loadCertTodo,
  loadHandbook,
  loadHandbookSigners,
  loadMyCerts,
  loadMyHandbookSign,
  remindExpiringCerts,
} from "@/lib/certs/data";
import { expiryOf, type Cert } from "@/lib/certs/rules";
import { todayLocalDate } from "@/lib/daily-log";
import { loadActivePeople } from "@/lib/leaving/data";
import { links } from "@/lib/links";
import { addDays } from "@/lib/payroll/schedule";
import { loadPayrollSettings } from "@/lib/payroll/settings";
import { requirePage } from "@/lib/perms/page";
import { createServiceClient } from "@/lib/supabase/server";
import { Empty, dayText } from "../requests/ui";
import { CertButton, PaperSignButton, RemoveButton, ReviewButtons, TrainingButton } from "./controls";
import { CertList, CertRow } from "./ui";

export const dynamic = "force-dynamic";

type View = "mine" | "todo" | "all" | "handbook";
const MISSING = <Empty title="證照與守則還沒啟用" text="資料庫更新後就可以用" />;

export default async function CertsPage({ searchParams }: { searchParams: Promise<{ view?: string }> }) {
  const { actor } = await requirePage("/certs");
  const access = await certAccess(actor);
  const owner = actor.role === "owner";
  const q = (await searchParams).view;
  const view: View = q === "todo" || q === "all" || q === "handbook" ? q : owner ? "todo" : "mine";
  if (view !== "mine" && !access) redirect("/certs");
  const todo = await loadCertTodo(actor.id);
  const manage = access === "manage";

  const tabs = [
    ...(owner ? [] : [{ view: "mine", label: "我的", count: todo.mine + (todo.handbook ? 1 : 0) }]),
    { view: "todo", label: "待處理", count: todo.review },
    { view: "all", label: "員工證照", count: 0 },
    { view: "handbook", label: "守則簽認", count: 0 },
  ];

  return (
    <div className="mx-auto max-w-7xl">
      <div className="mb-5 flex flex-wrap items-center justify-between gap-3 print:hidden">
        <h1 className="text-2xl font-semibold text-primary md:text-3xl">證照與守則</h1>
        {manage && (view === "todo" || view === "all") && <OfficeButtons />}
      </div>
      {access && (
        <nav className="mb-6 flex gap-1 overflow-x-auto border-b border-border print:hidden" aria-label="證照與守則的分頁">
          {tabs.map((t) => (
            <Link
              key={t.view}
              href={t.view === "mine" ? "/certs" : `/certs?view=${t.view}`}
              aria-current={view === t.view ? "page" : undefined}
              className={`inline-flex min-h-11 items-center gap-2 whitespace-nowrap border-b-2 px-4 text-sm ${
                view === t.view
                  ? "border-accent font-semibold text-primary"
                  : "border-transparent text-muted-foreground hover:text-foreground"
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
      )}
      {view === "mine" && <MineView userId={actor.id} />}
      {view === "todo" && <TodoView manage={manage} />}
      {view === "all" && <AllView manage={manage} />}
      {view === "handbook" && <HandbookView manage={manage} />}
    </div>
  );
}

async function OfficeButtons() {
  const people = await loadActivePeople();
  const today = todayLocalDate();
  return (
    <div className="flex flex-wrap gap-3">
      <TrainingButton people={people} today={today} dueOn={addDays(today, 30)} />
      <CertButton text="幫員工登記證照" people={people} today={today} />
    </div>
  );
}

const soonDays = async () => (await loadPayrollSettings(createServiceClient())).training.soon_days;

function Section({ title, count, children }: { title: string; count?: number; children: React.ReactNode }) {
  return (
    <section>
      <h2 className="mb-3 text-lg font-semibold text-primary">
        {title}
        {count !== undefined && <span className="ml-2 text-sm font-normal tabular-nums text-muted-foreground">{count} 張</span>}
      </h2>
      {children}
    </section>
  );
}

/* ------------------------------------------------------------------ */
/* 我的                                                                 */
/* ------------------------------------------------------------------ */

const WAITING_ME = ["sign", "upload", "rejected"];

async function MineView({ userId }: { userId: string }) {
  const [{ list, missing }, book, soon] = await Promise.all([loadMyCerts(userId), loadHandbook(), soonDays()]);
  if (missing) return MISSING;
  const signedOn = book ? await loadMyHandbookSign(book.id, userId) : null;
  const today = todayLocalDate();
  const row = { today, soonDays: soon };
  const todo = list.filter((c) => WAITING_ME.includes(c.status));
  const rest = list.filter((c) => !WAITING_ME.includes(c.status));
  return (
    <div className="space-y-8 lg:max-w-4xl">
      {book && (
        <div
          className={`flex flex-wrap items-center justify-between gap-3 rounded-lg border border-border bg-card px-4 py-3 ${
            signedOn ? "" : "border-l-4 border-l-warning"
          }`}
        >
          <p className="text-base tabular-nums text-foreground">
            {signedOn ? `員工守則 ${dayText(book.version)} 版，${dayText(signedOn)} 已簽名` : "員工守則有更新，請看完簽名"}
          </p>
          <Link
            href="/certs/handbook"
            className={
              signedOn
                ? "inline-flex h-11 items-center rounded-md border border-border px-5 text-sm text-foreground hover:border-copper"
                : "inline-flex h-12 items-center rounded-md bg-primary px-5 text-base font-semibold text-primary-foreground hover:bg-primary/90"
            }
          >
            {signedOn ? "看守則" : "看守則、簽名"}
          </Link>
        </div>
      )}
      {todo.length > 0 && (
        <Section title="要我處理的">
          <CertList>
            {todo.map((c) => (
              <CertRow key={c.id} cert={c} {...row}>
                {c.status === "sign" ? (
                  <Link
                    href={links.certAgreement(c.id)}
                    className="inline-flex h-12 items-center rounded-md bg-primary px-5 text-base font-semibold text-primary-foreground hover:bg-primary/90"
                  >
                    看約定書、簽名
                  </Link>
                ) : (
                  <CertButton text={c.status === "rejected" ? "重新上傳" : "上傳"} cert={c} today={today} primary />
                )}
                {!c.trained && <RemoveButton cert={c} />}
              </CertRow>
            ))}
          </CertList>
        </Section>
      )}
      <section>
        <div className="mb-3 flex flex-wrap items-center justify-between gap-3">
          <h2 className="text-lg font-semibold text-primary">我的證照</h2>
          <CertButton text="上傳證照" today={today} primary />
        </div>
        {rest.length === 0 ? (
          <Empty title="還沒有證照" />
        ) : (
          <CertList>
            {rest.map((c) => (
              <CertRow key={c.id} cert={c} {...row}>
                {c.status === "review" && !c.trained && <RemoveButton cert={c} />}
              </CertRow>
            ))}
          </CertList>
        )}
      </section>
    </div>
  );
}

/* ------------------------------------------------------------------ */
/* 會計、協理、核定人                                                     */
/* ------------------------------------------------------------------ */

async function TodoView({ manage }: { manage: boolean }) {
  const [{ list, missing }, soon] = await Promise.all([loadAllCerts(manage), soonDays(), remindExpiringCerts()]);
  if (missing) return MISSING;
  const today = todayLocalDate();
  const row = { today, soonDays: soon, showName: true };
  const byDate = (key: "exp_on" | "due_on") => (a: Cert, b: Cert) => (a[key] ?? "").localeCompare(b[key] ?? "");
  const review = list.filter((c) => c.status === "review").reverse();
  const training = list.filter((c) => WAITING_ME.includes(c.status)).sort(byDate("due_on"));
  const expiring = list.filter((c) => expiryOf(c, today, soon)).sort(byDate("exp_on"));
  if (review.length + training.length + expiring.length === 0) return <Empty title="目前沒有要處理的證照" />;
  return (
    <div className="space-y-9 lg:max-w-5xl">
      {review.length > 0 && (
        <Section title="等確認" count={review.length}>
          <CertList>
            {review.map((c) => (
              <CertRow key={c.id} cert={c} {...row}>
                {manage && <ReviewButtons id={c.id} name={c.name} />}
              </CertRow>
            ))}
          </CertList>
        </Section>
      )}
      {training.length > 0 && (
        <Section title="等本人簽名、上傳" count={training.length}>
          <CertList>
            {training.map((c) => (
              <CertRow key={c.id} cert={c} {...row}>
                {manage && <RemoveButton cert={c} />}
              </CertRow>
            ))}
          </CertList>
        </Section>
      )}
      {expiring.length > 0 && (
        <Section title="快到期、已過期" count={expiring.length}>
          <CertList>
            {expiring.map((c) => (
              <CertRow key={c.id} cert={c} {...row} />
            ))}
          </CertList>
        </Section>
      )}
    </div>
  );
}

async function AllView({ manage }: { manage: boolean }) {
  const [{ list, missing }, soon, people] = await Promise.all([loadAllCerts(manage), soonDays(), loadActivePeople()]);
  if (missing) return MISSING;
  const today = todayLocalDate();
  const filed = list.filter((c) => c.status === "filed");
  const groups = people
    .map((p) => ({ ...p, certs: filed.filter((c) => c.employee_id === p.id) }))
    .filter((p) => p.certs.length > 0);
  if (groups.length === 0) return <Empty title="還沒有歸檔的證照" />;
  return (
    <div className="grid grid-cols-1 items-start gap-6 xl:grid-cols-2">
      {groups.map((p) => (
        <Section key={p.id} title={p.name} count={p.certs.length}>
          <CertList>
            {p.certs.map((c) => (
              <CertRow key={c.id} cert={c} today={today} soonDays={soon}>
                {manage && (
                  <>
                    <CertButton text="修改" cert={c} people={people} today={today} />
                    <RemoveButton cert={c} />
                  </>
                )}
              </CertRow>
            ))}
          </CertList>
        </Section>
      ))}
    </div>
  );
}

async function HandbookView({ manage }: { manage: boolean }) {
  const book = await loadHandbook();
  if (!book) {
    return (
      <div className="space-y-4">
        <Empty title="還沒有放員工守則" />
        {manage && <EditLink text="放上員工守則" />}
      </div>
    );
  }
  const people = await loadHandbookSigners(book.id);
  const done = people.filter((p) => p.signedOn).length;
  const cell = "border-b border-divider px-4 py-2 text-left print:border print:border-black print:px-2";
  return (
    <div className="lg:max-w-4xl">
      <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
        <h2 className="text-lg font-semibold tabular-nums text-primary">
          員工守則 {dayText(book.version)} 版
          <span className="ml-3 text-sm font-normal text-muted-foreground">
            {done}／{people.length} 人已簽
          </span>
        </h2>
        <div className="flex flex-wrap gap-3 print:hidden">
          <Link
            href="/certs/handbook"
            className="inline-flex h-11 items-center rounded-md border border-border bg-card px-5 text-sm text-foreground hover:border-copper"
          >
            看守則
          </Link>
          {manage && <EditLink text="改守則" />}
          <PrintButton />
        </div>
      </div>
      <div className="overflow-hidden rounded-lg border border-border bg-card print:rounded-none print:border-0">
        <table className="w-full border-collapse text-base print:text-sm">
          <thead>
            <tr className="text-sm text-muted-foreground print:text-black">
              <th className={`${cell} font-medium`}>姓名</th>
              <th className={`${cell} font-medium`}>簽認日期</th>
              <th className={`${cell} font-medium`}>簽名</th>
            </tr>
          </thead>
          <tbody>
            {[...people]
              .sort((a, b) => Number(Boolean(a.signedOn)) - Number(Boolean(b.signedOn)))
              .map((p) => (
                <tr key={p.id} className="h-14">
                  <td className={`${cell} whitespace-nowrap font-medium text-primary print:text-black`}>{p.name}</td>
                  <td className={`${cell} tabular-nums`}>
                    {p.signedOn ? (
                      dayText(p.signedOn)
                    ) : (
                      <span className="text-warning-strong print:hidden">{p.account ? "還沒簽" : "沒有帳號，簽紙本"}</span>
                    )}
                  </td>
                  <td className={cell}>
                    {p.signature ? (
                      // 私有檔案的暫時連結,不走圖片最佳化
                      // eslint-disable-next-line @next/next/no-img-element
                      <img src={p.signature} alt={`${p.name}的簽名`} className="h-10 w-auto max-w-full" />
                    ) : p.signedOn ? (
                      "紙本"
                    ) : (
                      manage && !p.account && <PaperSignButton handbookId={book.id} employeeId={p.id} name={p.name} />
                    )}
                  </td>
                </tr>
              ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}

function EditLink({ text }: { text: string }) {
  return (
    <Link
      href="/certs/handbook/edit"
      className="inline-flex h-11 items-center rounded-md border border-border bg-card px-5 text-sm text-foreground hover:border-copper"
    >
      {text}
    </Link>
  );
}
