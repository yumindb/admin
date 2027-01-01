import { createElement } from "react";
import Link from "next/link";
import { ArrowRight } from "lucide-react";
import { NavCountBadge } from "@/components/nav-counts";
import { ProxyDutyCard } from "@/components/proxy-duty-card";
import { CertNotice } from "@/components/cert-notice";
import { loadRecentPunches, requestNow } from "@/lib/attendance/my-punches";
import type { Actor } from "@/lib/auth/require-role";
import { todayLocalDate } from "@/lib/daily-log";
import { buildHomeTiles } from "@/lib/home-tiles";
import { splitDelegations, type ProxyDelegation } from "@/lib/leave-proxy";
import type { ModuleCardModel, ModuleCards } from "@/lib/module-cards";
import { moduleIcon } from "@/lib/module-icons";
import { createClient } from "@/lib/supabase/server";
import { PunchTile } from "./punch-tile";

/**
 * 現場人員、工地主任的首頁(2026-12-23):打卡最大、排第一,直接寫今天的狀態;
 * 其他每天用的是大圖示,剩下的功能收在下面的小清單。
 * 比「全部功能」多查一次打卡紀錄;主任再多查一次自己的日誌(今天寫了沒、有沒有被退回)。
 */
export async function TileHome({
  actor,
  cards,
  delegations,
  punchOn,
}: {
  actor: Actor;
  cards: ModuleCards;
  delegations: ProxyDelegation[];
  punchOn: boolean;
}) {
  const { tiles, more } = buildHomeTiles(actor.role, cards);
  const today = todayLocalDate();
  const proxy = splitDelegations(delegations, today);
  const supabase = await createClient();
  const hasLogs = tiles.some((t) => t.key === "logs");

  const [events, logsRes] = await Promise.all([
    punchOn ? loadRecentPunches(supabase, actor.id) : Promise.resolve([]),
    hasLogs
      ? supabase
          .from("daily_logs")
          .select("status, log_date")
          .eq("supervisor_id", actor.id)
          .or(`status.eq.rejected,log_date.eq.${today}`)
          .limit(100)
      : Promise.resolve({ data: null }),
  ]);
  const logs = logsRes.data ?? [];
  const rejected = logs.filter((l) => l.status === "rejected").length;
  const todays = logs.filter((l) => l.log_date === today).map((l) => l.status as string);
  const logStatus = todays.some((s) => s === "submitted" || s === "approved")
    ? "今天的送出了"
    : todays.length > 0
      ? "今天的還沒送出"
      : "今天還沒寫";

  const text: Record<string, string> = {
    logs: logStatus,
    "field-reports": "寫做了什麼、附照片",
    me: "打卡紀錄、薪資單、請假",
  };
  const rest = tiles.filter((t) => !(punchOn && t.key === "attendance"));
  const punch = punchOn ? tiles.find((t) => t.key === "attendance") : undefined;

  return (
    <div className="mx-auto max-w-3xl">
      <h1 className="mb-4 text-2xl font-semibold text-primary md:text-3xl">
        {new Date().toLocaleDateString("zh-TW", {
          month: "long",
          day: "numeric",
          weekday: "long",
          timeZone: "Asia/Taipei",
        })}
      </h1>

      <ProxyDutyCard active={proxy.active} upcoming={proxy.upcoming} today={today} className="mb-4" />
      <CertNotice actor={actor} className="mb-4" />

      <ul className="grid grid-cols-2 gap-3 md:gap-4">
        {punch && (
          <li className="col-span-2">
            <PunchTile accountId={actor.id} initialEvents={events} serverNow={requestNow()} />
          </li>
        )}
        {rest.map((t, i) => (
          // 單數個的時候第一個佔滿一排,不留空格;之後多一格就自動變成兩個兩個
          <li key={t.key} className={i === 0 && rest.length % 2 === 1 ? "col-span-2" : ""}>
            <Tile
              card={t}
              // 首頁的回報就是要送一則;看送過的從底部「回報」進去
              href={t.key === "field-reports" ? "/field-reports/new" : t.href!}
              title={t.key === "field-reports" ? "回報" : t.title}
              text={text[t.key]}
              alert={t.key === "logs" && rejected > 0 ? `退回 ${rejected}` : undefined}
              wide={i === 0 && rest.length % 2 === 1}
            />
          </li>
        ))}
      </ul>

      {more.length > 0 && (
        <section aria-label="其他功能" className="mt-6">
          <ul className="grid grid-cols-2 gap-px overflow-hidden rounded-2xl border border-border bg-divider md:grid-cols-3">
            {more.map((c) => {
              const Icon = moduleIcon(c.icon);
              return (
                <li key={c.key} data-module={c.key} data-state="open" className="bg-card">
                  <Link
                    href={c.href!}
                    className="flex min-h-14 items-center gap-2 px-3 py-2 sm:gap-2.5 sm:px-3.5 text-base text-primary transition-colors hover:bg-surface active:bg-surface-hover"
                  >
                    <Icon className="size-5 shrink-0 text-copper" strokeWidth={1.75} aria-hidden />
                    <span className="min-w-0 flex-1 break-keep">
                      {c.key === "logs" ? "代理日誌" : c.title}
                    </span>
                    {c.badge && <NavCountBadge source={c.badge.source} label={c.badge.label} />}
                  </Link>
                </li>
              );
            })}
            {/* 最後一排沒排滿就補白,不然會露出灰色的底(手機兩欄、電腦三欄) */}
            {more.length % 2 === 1 && <li aria-hidden className="bg-card md:hidden" />}
            {more.length % 3 > 0 && (
              <li aria-hidden className={`hidden bg-card md:block ${more.length % 3 === 1 ? "md:col-span-2" : ""}`} />
            )}
          </ul>
        </section>
      )}
    </div>
  );
}

function Tile({
  card,
  href,
  title,
  text,
  alert,
  wide,
}: {
  card: ModuleCardModel;
  href: string;
  title: string;
  text?: string;
  alert?: string;
  wide: boolean;
}) {
  return (
    <Link
      href={href}
      data-module={card.key}
      data-state="open"
      className={`relative flex h-full rounded-2xl border border-border bg-card p-4 transition-colors hover:border-copper active:border-copper active:bg-surface ${
        wide ? "min-h-24 items-center gap-4" : "min-h-36 flex-col justify-between gap-3"
      }`}
    >
      <span className="flex size-14 shrink-0 items-center justify-center rounded-2xl bg-copper-soft text-copper">
        {createElement(moduleIcon(card.icon), { className: "size-7", strokeWidth: 1.75, "aria-hidden": true })}
      </span>
      <span className="min-w-0 flex-1">
        <span className="block text-xl font-semibold text-primary">{title}</span>
        {text && <span className="mt-0.5 block text-sm text-muted-foreground">{text}</span>}
      </span>
      {alert && (
        <span className={`rounded-full bg-destructive px-2.5 py-0.5 text-sm font-semibold text-white ${wide ? "" : "absolute right-4 top-4"}`}>
          {alert}
        </span>
      )}
      {wide && <ArrowRight className="size-5 shrink-0 text-faint" aria-hidden />}
    </Link>
  );
}
