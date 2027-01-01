"use client";

import Link from "next/link";
import { useState } from "react";
import { Check } from "lucide-react";
import { toast } from "sonner";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import type { RowView } from "@/lib/day-check/data";
import { links } from "@/lib/links";
import { DAY_VALUE_LABEL, ROSTER_GROUP_LABEL, type DayValue, type RosterGroup } from "@/lib/payroll/attendance-days";
import { useRun } from "../leaving/controls";
import { confirmDaysAction, judgeReportAction } from "./actions";

const COLS = "md:grid-cols-[7rem_minmax(0,1.1fr)_minmax(0,1.3fr)_minmax(0,1.6fr)_8.5rem]";
const chip = (on: boolean) =>
  `inline-flex h-11 items-center whitespace-nowrap rounded-md border px-3 text-sm disabled:opacity-60 md:h-9 ${
    on ? "border-accent bg-copper-soft font-semibold text-accent" : "border-border bg-white text-foreground hover:border-copper"
  }`;

const amount = (d: { days: DayValue; ot: number }) =>
  [d.days === 0 ? (d.ot > 0 ? "只有加班" : "不算出工") : DAY_VALUE_LABEL[String(d.days)], d.ot > 0 ? `加班 ${d.ot} 小時` : ""].filter(Boolean).join("，");

type Pick = { days?: DayValue; stay?: boolean };

export function DayBoard({ date, rows, locked, openReports }: { date: string; rows: RowView[]; locked: boolean; openReports: boolean }) {
  const { run, pending, error } = useRun();
  const [picks, setPicks] = useState<Record<string, Pick>>({});
  const [failing, setFailing] = useState<{ id: string; site: string; name: string } | null>(null);
  const pick = (id: string, p: Pick) => setPicks((all) => ({ ...all, [id]: { ...all[id], ...p } }));

  const waiting = (r: RowView) => r.mine && (r.state === "todo" || r.state === "stale");
  const ready = (r: RowView) => waiting(r) && (r.choices.length === 0 || picks[r.id]?.days !== undefined);

  function confirm(list: RowView[]) {
    run(
      () => confirmDaysAction({ date, entries: list.map((r) => ({ userId: r.id, ...picks[r.id] })) }),
      list.length === 1 ? `${list[0].name} 確認好了` : `已確認 ${list.length} 人`,
      (res) => {
        if (res.skipped?.length) toast.warning(`${res.skipped.join("、")} 沒有存到，資料剛剛變了，請再看一次`);
      },
    );
  }

  if (rows.length === 0) {
    return <p className="rounded-md border border-border bg-card px-4 py-10 text-center text-muted-foreground">這天還沒有人打卡</p>;
  }

  return (
    <div className="space-y-8">
      {error && (
        <p role="alert" className="border-l-4 border-destructive bg-card px-3 py-2 text-sm text-destructive">
          {error}
        </p>
      )}
      {(["site", "office"] as RosterGroup[]).map((g) => {
        const list = rows.filter((r) => r.group === g);
        if (list.length === 0) return null;
        const can = list.filter(ready);
        const left = list.filter((r) => r.mine && r.state !== "done" && r.state !== "recorded" && !ready(r)).length;
        return (
          <section key={g}>
            <div className="mb-3 flex flex-wrap items-center justify-between gap-3">
              <h2 className="text-lg font-semibold text-primary">{ROSTER_GROUP_LABEL[g]}</h2>
              {!locked && can.length > 1 && (
                <button
                  type="button"
                  disabled={pending}
                  onClick={() => confirm(can)}
                  className="inline-flex h-11 items-center rounded-md bg-primary px-4 text-sm font-semibold text-primary-foreground hover:bg-primary/90 disabled:opacity-50"
                >
                  確認這 {can.length} 人{left > 0 ? `（另外 ${left} 人還不能確認）` : ""}
                </button>
              )}
            </div>
            <div className="rounded-md border border-border bg-card">
              <div className={`hidden gap-4 border-b border-border bg-surface px-4 py-2.5 text-sm text-muted-foreground md:grid ${COLS}`}>
                <span>姓名</span>
                <span>打卡</span>
                <span>系統算出</span>
                <span>現場回報</span>
                <span className="text-right">確認</span>
              </div>
              <ul className="divide-y divide-divider">
                {list.map((r) => (
                  <Row
                    key={r.id}
                    row={r}
                    picked={picks[r.id] ?? {}}
                    locked={locked}
                    pending={pending}
                    openReports={openReports}
                    onPick={(p) => pick(r.id, p)}
                    onConfirm={() => confirm([r])}
                    onPass={(id) => run(() => judgeReportAction({ reportId: id, passed: true }), "改成合格了")}
                    onFail={(rep) => setFailing({ id: rep.id, site: rep.site, name: r.name })}
                    ready={ready(r)}
                  />
                ))}
              </ul>
            </div>
          </section>
        );
      })}
      <ConfirmDialog
        open={failing !== null}
        title={`請${failing?.name ?? ""}補寫回報？`}
        description={`${failing?.site ?? ""}這份先算不合格，會通知本人補好再送一次。`}
        confirmText="不合格，通知本人"
        cancelText="取消"
        pending={pending}
        onCancel={() => setFailing(null)}
        onConfirm={() => {
          if (failing) run(() => judgeReportAction({ reportId: failing.id, passed: false }), `已通知 ${failing.name}`, () => setFailing(null));
        }}
      />
    </div>
  );
}

function Row({
  row: r,
  picked,
  locked,
  pending,
  ready,
  openReports,
  onPick,
  onConfirm,
  onPass,
  onFail,
}: {
  row: RowView;
  picked: Pick;
  locked: boolean;
  pending: boolean;
  ready: boolean;
  openReports: boolean;
  onPick: (p: Pick) => void;
  onConfirm: () => void;
  onPass: (id: string) => void;
  onFail: (r: { id: string; site: string }) => void;
}) {
  const open = r.state === "todo" || r.state === "stale";
  const edit = open && r.mine && !locked;
  const shown = r.saved && !open ? r.saved : r.calc;
  return (
    <li className={`grid items-start gap-x-4 gap-y-3 px-4 py-4 ${COLS}`}>
      <p className="break-words text-base font-semibold text-primary">{r.name}</p>

      <div className="min-w-0">
        <p className="tabular-nums text-foreground">{r.clock}</p>
        {r.sites.map((s) => (
          <p key={s.label} className="break-words text-sm text-muted-foreground">
            {s.label}
            {s.hint && <span className="text-warning">（{s.hint}）</span>}
          </p>
        ))}
      </div>

      <div className="min-w-0 space-y-2">
        {shown && (!edit || r.choices.length === 0) && <p className="text-foreground">{amount(shown)}</p>}
        {edit && r.choices.length > 0 && (
          <div className="flex flex-wrap gap-2" role="group" aria-label={`${r.name}算幾天`}>
            {r.choices.map((d) => (
              <button key={d} type="button" aria-pressed={picked.days === d} onClick={() => onPick({ days: d })} className={chip(picked.days === d)}>
                {d === 0 ? "不算出工" : DAY_VALUE_LABEL[String(d)]}
              </button>
            ))}
          </div>
        )}
        {edit && r.stay > 0 && (
          <button type="button" aria-pressed={!!picked.stay} onClick={() => onPick({ stay: !picked.stay })} className={chip(!!picked.stay)}>
            {picked.stay && <Check className="mr-1 size-4" aria-hidden />}
            上班時間以外的 {r.stay} 小時算加班
          </button>
        )}
        {r.state === "stale" && <p className="text-sm text-warning">打卡或加班單後來有變，請重新確認</p>}
        {r.tips.map((t) => (
          <p key={t} className="text-sm text-warning">
            {t}
          </p>
        ))}
      </div>

      <div className="min-w-0 space-y-2 text-sm">
        {r.logs.map((s) => (
          <p key={`log-${s}`} className="break-words text-foreground">
            {s}：有寫日誌
          </p>
        ))}
        {r.reports.map((rep) => (
          <div key={rep.id}>
            <p className="break-words text-foreground">
              <span className="text-muted-foreground">{rep.site}：</span>
              {openReports ? (
                <Link href={links.fieldReport(rep.id)} className="underline-offset-2 hover:text-accent hover:underline">
                  {rep.text}
                </Link>
              ) : (
                rep.text
              )}
            </p>
            {rep.passed === false ? (
              <p className="mt-1 flex flex-wrap items-center gap-x-3 text-destructive">
                {rep.fixed ? "本人改好了，請再看一次" : "不合格，等本人補"}
                {r.mine && !locked && (
                  <button type="button" disabled={pending} onClick={() => onPass(rep.id)} className="inline-flex min-h-11 items-center text-accent underline-offset-2 hover:underline md:min-h-8">
                    改成合格
                  </button>
                )}
              </p>
            ) : (
              r.mine &&
              !locked &&
              rep.text !== "只有照片" && (
                <button type="button" disabled={pending} onClick={() => onFail(rep)} className="inline-flex min-h-11 items-center text-muted-foreground underline-offset-2 hover:text-destructive hover:underline md:min-h-8">
                  不合格
                </button>
              )
            )}
          </div>
        ))}
        {r.missing
          .filter((s) => !r.reports.some((rep) => rep.site === s && rep.passed === false))
          .map((s) => (
            <p key={`miss-${s}`} className="break-words text-warning">
              {s}：還沒回報
            </p>
          ))}
        {r.reports.length + r.logs.length + r.missing.length === 0 && <p className="text-muted-foreground">不用回報</p>}
      </div>

      <div className="text-sm md:text-right">
        {edit ? (
          <button
            type="button"
            disabled={pending || !ready}
            onClick={onConfirm}
            className="inline-flex h-11 w-full items-center justify-center rounded-md bg-primary px-4 text-base font-semibold text-primary-foreground hover:bg-primary/90 disabled:opacity-50 md:w-auto md:text-sm"
          >
            {!ready ? "先選算幾天" : r.state === "stale" ? "重新確認" : "確認"}
          </button>
        ) : r.state === "done" ? (
          <p className="text-success">
            <Check className="mr-1 inline size-4" aria-hidden />
            {r.saved?.by ? `${r.saved.by}確認了` : "確認了"}
          </p>
        ) : r.state === "recorded" ? (
          <p className="text-muted-foreground">會計已經登記</p>
        ) : r.state === "open" ? (
          <p className="text-muted-foreground">{r.tips.includes("還沒打下班卡") || r.tips.includes("沒有上班卡") ? "卡補齊才能確認" : "還在上班"}</p>
        ) : (
          <p className="text-muted-foreground">{locked ? "" : r.who}</p>
        )}
      </div>
    </li>
  );
}
