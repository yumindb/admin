import type { Metadata } from "next";
import { notFound, redirect } from "next/navigation";
import { tryGetActor } from "@/lib/auth/require-role";
import { isSystemAdmin } from "@/lib/monitor/access";
import { createClient } from "@/lib/supabase/server";
import { readSetting } from "@/lib/settings";
import { FOUNDATION, GANTT, HISTORY, LESSONS, MONTHS } from "./content";
import { ROADMAP_RANKING_KEY, parseSavedRanking } from "./ranking";
import { RankingBoard } from "./ranking-board";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "預計時程", robots: { index: false, follow: false } };

/**
 * 預計時程（給 Phil）。選單裡沒有連結，直接打網址進來。
 * 核定人（owner）可以看也可以存排序；系統管理者（Evelyn，SYSTEM_ADMIN_USERNAMES）只能看，
 * 用來確認 Phil 看到的畫面。其他人 404，不透露有這一頁。
 */
export default async function RoadmapPage() {
  const actor = await tryGetActor();
  if (!actor) redirect("/login?next=/roadmap");
  if (actor.role !== "owner" && !isSystemAdmin(actor)) notFound();

  const supabase = await createClient();
  const saved = parseSavedRanking(await readSetting(supabase, ROADMAP_RANKING_KEY));

  return (
    <div className="mx-auto max-w-5xl pb-16">
      <header className="-mx-4 rounded-none bg-primary px-5 py-8 text-primary-foreground sm:mx-0 sm:rounded-lg md:px-8 md:py-10">
        <p className="text-sm opacity-80">裕民系統預計時程 · 2026 年 12 月版</p>
        {/* globals.css 的 h1 規則（沒有 layer）會蓋過 utility，所以這裡要 important */}
        <h1 className="mt-2 font-serif text-3xl font-bold leading-tight text-white! md:text-4xl">
          先打好地基，
          <br />
          之後的功能一項一項往下做
        </h1>
        <p className="mt-4 max-w-2xl leading-relaxed opacity-90">
          Evelyn 全部透過 AI 開發工具（Claude Code）來做。寫程式本身很快，進度主要看裕民的資料和回覆、試用與上線後的調整，所以以「月」排，預計月份照過去 8 個月的實際進度推估。
        </p>
        <p className="mt-3 max-w-2xl leading-relaxed opacity-90">
          <b className="text-white">12 月到 2 月是地基</b>：權限與功能模組、首頁改版、AI 窗口（1 月能問、2 月能交待工作）、NAS 連線，順序固定。
          <b className="text-white">之後的功能 Evelyn 先排好建議順序</b>，Phil 有意見往下拉就可以調。
        </p>
      </header>

      <Gantt />

      <section className="mt-10" aria-labelledby="rank-h">
        <h2 id="rank-h" className="font-serif text-2xl font-bold text-primary">功能的建議順序</h2>
        <p className="mt-2 max-w-2xl leading-relaxed">
          3 月起照這個順序做，每一項寫了為什麼排在這裡。Phil 沒意見就不用動；想先有哪一項，用 ↑ ↓ 調整後按「儲存排序」，Evelyn 這邊就看得到，「預計幾月完成」也會跟著變。之後想改隨時回來改。
        </p>
        <div className="mt-4">
          <RankingBoard
            initialOrder={saved?.order ?? null}
            initialNote={saved?.note ?? ""}
            savedBy={saved?.savedBy ?? ""}
            savedAt={saved?.savedAt ?? ""}
            canEdit={actor.role === "owner"}
          />
        </div>
      </section>

      <section className="mt-12" aria-labelledby="base-h">
        <h2 id="base-h" className="font-serif text-2xl font-bold text-primary">地基：12 月到 2 月</h2>
        <p className="mt-2 text-sm text-muted-foreground">粗體是會影響大家日常做法的里程碑。</p>
        <table className="mt-3 w-full border-collapse text-sm md:text-base">
          <thead className="hidden md:table-header-group">
            <tr className="border-b-2 border-primary text-left text-primary">
              <th className="py-2 pr-3 font-medium">月份</th>
              <th className="py-2 pr-3 font-medium">項目</th>
              <th className="py-2 font-medium">需要裕民提供</th>
            </tr>
          </thead>
          <tbody>
            {FOUNDATION.map((r) => (
              <tr key={r.title} className="grid grid-cols-[3.5rem_minmax(0,1fr)] gap-x-3 border-b border-border py-3 md:table-row md:py-0">
                <td className="whitespace-nowrap font-bold text-primary md:py-3 md:pr-3 md:align-top">{r.month}</td>
                <td className={`md:py-3 md:pr-3 md:align-top ${r.key ? "font-bold text-primary" : ""}`}>
                  {r.title}
                  {r.done && <span className="ml-2 text-xs font-normal text-accent">✓ 已完成</span>}
                </td>
                <td className="col-start-2 text-muted-foreground md:py-3 md:align-top">{r.need}</td>
              </tr>
            ))}
          </tbody>
        </table>
        <p className="mt-3 text-sm text-muted-foreground">
          春節（2027 年 2 月初）那週不排新功能。12 月薪資結算時特休、假別還沒進系統，請假扣薪先手動輸入。裕民的資料或回覆晚到，該項往後移，先做下一項。
        </p>
      </section>

      <section className="mt-12" aria-labelledby="lesson-h">
        <h2 id="lesson-h" className="font-serif text-2xl font-bold text-primary">參考另一個已上線的內部 AI 系統</h2>
        <p className="mt-2 max-w-2xl leading-relaxed">
          Evelyn 另外做過一套已經在用的公司內部系統，也有 AI 問答。從它的經驗，裕民這邊這樣安排：
        </p>
        <ol className="mt-3 max-w-3xl list-decimal space-y-2 pl-6 leading-relaxed">
          {LESSONS.map((l) => (
            <li key={l.lead}>
              <b className="text-primary">{l.lead}</b>
              {l.text}
            </li>
          ))}
        </ol>
      </section>

      <section className="mt-12 grid gap-6 md:grid-cols-2" aria-labelledby="how-h">
        <div>
          <h2 id="how-h" className="font-serif text-2xl font-bold text-primary">預計月份怎麼來的</h2>
          <p className="mt-3 leading-relaxed">
            照 2026 年 4 月到現在實際做完的功能推估（下面「已經完成的工作」）：每個功能依大小，跟過去做過的類似功能比，再照上面的順序往後排。
          </p>
          <p className="mt-2 leading-relaxed">
            寫程式本身很快 — 例如薪資月結，從開始做到用老闆娘 10 月的資料把六個人的實領金額都算對，一天內完成。
            比較花時間的是等資料、試用和上線後調整，所以預計月份已經留了這些空間。
          </p>
        </div>
        <div className="self-start rounded-lg bg-muted p-5">
          <p className="font-medium text-primary">會讓進度往後的，通常是這幾件事</p>
          <ul className="mt-2 list-disc space-y-1 pl-5">
            <li>裕民的資料晚到：財務系統的完整資料匯出、要自動化的圖與繪圖規範、20 句話、公司主機與 NAS、投保薪資、到職日、表單範本</li>
            <li>規則還沒拍板：假別給薪、季獎金、加班費算法</li>
            <li>試用後要調整的地方比預期多</li>
            <li>中途插進來的急事（會先跟 Phil 說要往後移哪一項）</li>
          </ul>
        </div>
      </section>

      <section className="mt-12" aria-labelledby="hist-h">
        <h2 id="hist-h" className="font-serif text-2xl font-bold text-primary">已經完成的工作</h2>
        <p className="mt-2 text-sm text-muted-foreground">每一項的細節與程式修改紀錄，Evelyn 都有留存，可以隨時對照。</p>
        <ol className="mt-4 border-l-2 border-border pl-5">
          {HISTORY.map((h) => (
            <li key={h.month} className="relative pb-6 last:pb-0">
              <span className="absolute -left-[1.6rem] top-1.5 size-3 rounded-full bg-primary" aria-hidden />
              <p className="font-serif text-lg font-bold text-primary">{h.month}</p>
              <ul className="mt-1 list-disc space-y-1 pl-5 leading-relaxed">
                {h.items.map((t) => (
                  <li key={t}>{t}</li>
                ))}
              </ul>
            </li>
          ))}
        </ol>
      </section>
    </div>
  );
}

function Gantt() {
  const cols = "grid grid-cols-[0_repeat(8,minmax(0,1fr))] sm:grid-cols-[9rem_repeat(8,minmax(0,1fr))] items-center";
  return (
    <div className="mt-6 rounded-lg border border-border bg-card px-3 py-4 sm:px-5" role="img" aria-label="2026 年 12 月到 2027 年 7 月的工作橫道圖">
      <div className={`${cols} border-b border-border pb-1.5 text-center text-xs text-muted-foreground`}>
        <div className="invisible text-left sm:visible">項目</div>
        {MONTHS.map((m) => (
          <div key={m} className="whitespace-nowrap">{m}</div>
        ))}
      </div>
      {GANTT.map((row) => (
        <div key={row.title} className={`${cols} grid-rows-[auto_1.75rem] border-b border-border py-2 last:border-b-0 sm:grid-rows-1 sm:min-h-12`}>
          <div className="col-span-full pb-1 text-sm font-medium leading-snug text-primary sm:col-span-1 sm:pb-0 sm:pr-2">
            {row.title}
            {row.sub && <span className="block text-xs font-normal text-muted-foreground">{row.sub}</span>}
          </div>
          {row.bars?.map((b) => (
            <div
              key={b.label}
              style={{ gridColumn: `${b.from + 2} / ${b.to + 2}` }}
              className={`mx-0.5 h-6 truncate rounded px-2 text-[0px] leading-6 text-white sm:text-xs ${
                b.tone === "soft"
                  ? "bg-[#4F7391]"
                  : b.tone === "open"
                    ? "bg-[repeating-linear-gradient(135deg,#4F7391_0_10px,#7d97ad_10px_20px)]"
                    : "bg-primary"
              }`}
            >
              {b.label}
            </div>
          ))}
          {row.miles?.map((m) => (
            <div
              key={m.label}
              style={{ gridColumn: `${m.at + 2} / ${m.at + 3}` }}
              className="flex items-center justify-center gap-1.5 whitespace-nowrap text-xs font-bold text-accent sm:justify-start sm:pl-1"
            >
              <span className="size-3 shrink-0 rotate-45 bg-accent" aria-hidden />
              <span className="hidden sm:inline">{m.label}</span>
            </div>
          ))}
        </div>
      ))}
    </div>
  );
}
