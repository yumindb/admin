"use client";

import { useState } from "react";
import { Check, MapPin } from "lucide-react";
import { orderCrewPeople } from "@/lib/logs/crew";
import type { CrewData } from "./crew-actions";

/**
 * 施工日誌「今日上工」：今天在這個工地上工的員工。
 * 打過上班卡的人一打開就勾好（標「已打卡 08:02」），主任只補沒打卡的人。
 * 點工沒有帳號，照舊填下面的「點工人數」。
 */
export function CrewPicker({
  data,
  loading,
  value,
  onChange,
  half,
  onHalfChange,
}: {
  data: CrewData | undefined;
  loading: boolean;
  value: string[];
  onChange: (next: string[]) => void;
  /** 勾了的人裡面只上半天的 */
  half: string[];
  onHalfChange: (next: string[]) => void;
}) {
  const [showOthers, setShowOthers] = useState(false);
  // 半天是少數:平常收起來,已經有人標半天就直接打開
  const [halfOpen, setHalfOpen] = useState(false);

  if (loading || !data) {
    return <p className="text-sm text-muted-foreground">{loading ? "正在載入人員名單…" : "先選案件與日期"}</p>;
  }
  if (data.people.length === 0) {
    return <p className="text-sm text-muted-foreground">名單讀不到，這一區可以先跳過。</p>;
  }

  const { main, others } = orderCrewPeople(data.people, {
    clocked: data.clocked,
    selected: value,
    lastCrew: data.lastCrew,
  });
  const clockedIds = Object.keys(data.clocked);
  const clockedMissing = clockedIds.filter((id) => !value.includes(id));
  const lastMissing = data.lastCrew.filter((id) => !value.includes(id));

  const toggle = (id: string) => onChange(value.includes(id) ? value.filter((v) => v !== id) : [...value, id]);
  const toggleHalf = (id: string) => onHalfChange(half.includes(id) ? half.filter((v) => v !== id) : [...half, id]);
  const nameOf = new Map(data.people.map((p) => [p.id, p.name]));
  const picked = [...main, ...others].filter((p) => value.includes(p.id));
  const addAll = (ids: string[]) => onChange([...value, ...ids.filter((id) => !value.includes(id))]);

  const chip = (p: { id: string; name: string }) => {
    const on = value.includes(p.id);
    const time = data.clocked[p.id];
    return (
      <button
        key={p.id}
        type="button"
        role="checkbox"
        aria-checked={on}
        onClick={() => toggle(p.id)}
        className={`inline-flex min-h-11 items-center gap-1.5 whitespace-nowrap rounded-md border px-3 text-sm transition-colors ${
          on
            ? "border-accent bg-accent/10 font-medium text-accent"
            : "border-border bg-white text-foreground hover:border-accent/60"
        }`}
      >
        {on ? <Check className="size-4 shrink-0" /> : <span className="size-4 shrink-0" aria-hidden />}
        {p.name}
        {on && half.includes(p.id) && <span className="rounded bg-accent px-1 text-xs font-medium text-white">半天</span>}
        {time && (
          <span className={`inline-flex items-center gap-0.5 text-xs ${on ? "text-accent/80" : "text-muted-foreground"}`}>
            <MapPin className="size-3" />
            {time}
          </span>
        )}
      </button>
    );
  };

  return (
    <div className="space-y-3">
      <p className="text-xs text-muted-foreground">
        {clockedIds.length > 0
          ? `今天在這個工地打過上班卡的 ${clockedIds.length} 人已經勾好（標了打卡時間）。沒打卡的人點名字補上；臨時叫來的點工不用勾，填下面的點工人數。`
          : "點名字勾今天有來的人；臨時叫來的點工不用勾，填下面的點工人數。"}
      </p>

      {(clockedMissing.length > 0 || (value.length === 0 && lastMissing.length > 0)) && (
        <div className="flex flex-wrap gap-2">
          {clockedMissing.length > 0 && (
            <button
              type="button"
              onClick={() => addAll(clockedMissing)}
              className="min-h-11 rounded-md border border-accent/50 bg-accent/[0.06] px-3 text-sm text-accent hover:bg-accent/10"
            >
              勾回已打卡的 {clockedMissing.length} 人
            </button>
          )}
          {value.length === 0 && lastMissing.length > 0 && (
            <button
              type="button"
              onClick={() => addAll(lastMissing)}
              className="min-h-11 rounded-md border border-border bg-white px-3 text-sm text-primary hover:border-accent hover:text-accent"
            >
              同上次名單（{lastMissing.length} 人）
            </button>
          )}
        </div>
      )}

      {main.length > 0 && <div className="flex flex-wrap gap-2">{main.map(chip)}</div>}

      {others.length > 0 && (
        <div>
          {showOthers || main.length === 0 ? (
            <div className="flex flex-wrap gap-2">{others.map(chip)}</div>
          ) : (
            <button
              type="button"
              onClick={() => setShowOthers(true)}
              className="min-h-11 text-sm text-primary underline underline-offset-4 hover:text-accent"
            >
              其他人（{others.length}）
            </button>
          )}
        </div>
      )}

      {/* 只上半天的人:出勤登記帶入時照半天算 */}
      {value.length > 0 &&
        (halfOpen || half.length > 0 ? (
          <div className="space-y-2 rounded-md border border-border bg-white p-3">
            <p className="text-xs text-muted-foreground">點名字標「半天」，再點一次改回全天。</p>
            <div className="flex flex-wrap gap-2">
              {picked.map((p) => {
                const on = half.includes(p.id);
                return (
                  <button
                    key={p.id}
                    type="button"
                    role="checkbox"
                    aria-checked={on}
                    aria-label={`${p.name} 只上半天`}
                    onClick={() => toggleHalf(p.id)}
                    className={`inline-flex min-h-11 items-center gap-1.5 whitespace-nowrap rounded-md border px-3 text-sm transition-colors ${
                      on
                        ? "border-accent bg-accent font-medium text-white"
                        : "border-border bg-white text-foreground hover:border-accent/60"
                    }`}
                  >
                    {p.name}
                    <span className={`text-xs ${on ? "text-white/90" : "text-muted-foreground"}`}>{on ? "半天" : "全天"}</span>
                  </button>
                );
              })}
            </div>
          </div>
        ) : (
          <button
            type="button"
            onClick={() => setHalfOpen(true)}
            className="min-h-11 text-sm text-primary underline underline-offset-4 hover:text-accent"
          >
            有人只做半天？
          </button>
        ))}

      <p className="text-sm text-foreground">
        已勾 <span className="font-medium text-primary">{value.length}</span> 人
        {half.length > 0 && (
          <span className="text-muted-foreground">
            ，其中 {half.length} 人半天（{half.map((id) => nameOf.get(id) ?? "？").join("、")}）
          </span>
        )}
      </p>
    </div>
  );
}
