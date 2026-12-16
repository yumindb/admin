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
}: {
  data: CrewData | undefined;
  loading: boolean;
  value: string[];
  onChange: (next: string[]) => void;
}) {
  const [showOthers, setShowOthers] = useState(false);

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
          : "今天還沒有人在這個工地打卡。點名字勾今天有來的人；臨時叫來的點工不用勾，填下面的點工人數。"}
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

      <p className="text-sm text-foreground">
        已勾 <span className="font-medium text-primary">{value.length}</span> 人
      </p>
    </div>
  );
}
