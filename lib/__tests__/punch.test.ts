import { describe, expect, it } from "vitest";
import {
  groupPunchDays,
  isEarlyOut,
  isLateSync,
  mergePunches,
  punchActions,
  punchState,
  punchStatusText,
  resolvePressedAt,
  type PunchEvent,
  type PunchSite,
} from "../attendance/punch";
import { parsePlaces, PlacesSchema } from "../attendance/places";

const at = (tpe: string) => new Date(`${tpe.replace(" ", "T")}:00+08:00`).toISOString();
const ms = (tpe: string) => Date.parse(at(tpe));
const C1: PunchSite = { case_id: "c1", place_id: null };
const C2: PunchSite = { case_id: "c2", place_id: null };
function p(id: string, type: "in" | "out", tpe: string, site: PunchSite = C1, extra: Partial<PunchEvent> = {}): PunchEvent {
  return { id, client_id: null, event_type: type === "in" ? "clock_in" : "clock_out", at: at(tpe), label: site.case_id ?? "", ...site, ...extra };
}

describe("打卡主按鈕", () => {
  const main = (events: PunchEvent[], now: string, selected: PunchSite | null = C1) =>
    punchActions(punchState(events, ms(now)), selected)!;

  it("一整天三個地方:上班 → 下一個工地 → 下班", () => {
    const e = [p("1", "in", "2027-01-04 08:02")];
    expect(main([], "2027-01-04 08:00").main).toMatchObject({ type: "clock_in", label: "上班打卡" });
    expect(main(e, "2027-01-04 09:00").main).toMatchObject({ type: "clock_out", label: "下班打卡", site: "current" });
    // 選到別的工地:主按鈕變「到下一個工地」,下班仍然按得到
    const moved = main(e, "2027-01-04 13:00", C2);
    expect(moved.main).toMatchObject({ type: "clock_in", label: "到下一個工地" });
    expect(moved.others.some((a) => a.type === "clock_out")).toBe(true);
    e.push(p("2", "in", "2027-01-04 13:00", C2));
    expect(main(e, "2027-01-04 17:00", C2).main.type).toBe("clock_out");
  });

  it("下班卡一天只能打一次:打了當天沒有按鈕,隔天恢復", () => {
    const e = [p("1", "in", "2027-01-04 08:00"), p("2", "out", "2027-01-04 12:00")];
    const s = punchState(e, ms("2027-01-04 13:00"));
    expect(s.done?.id).toBe("2");
    expect(punchActions(s, C2)).toBeNull();
    expect(main(e, "2027-01-05 08:00").main.label).toBe("上班打卡");
    // 忘了打上班、只打下班的也一樣
    expect(punchState([e[1]], ms("2027-01-04 13:00")).done?.id).toBe("2");
    // 辦公室補登上班之後就能打下班
    const back = punchState([...e, p("3", "in", "2027-01-04 13:00")], ms("2027-01-04 17:00"));
    expect([back.done, punchActions(back, C1)?.main.type]).toEqual([null, "clock_out"]);
  });

  it("早上下班的夜班:當天還可以再上班,之後再下班才算收工", () => {
    const night = [p("1", "in", "2027-01-04 20:00"), p("2", "out", "2027-01-05 05:00")];
    expect(punchState(night, ms("2027-01-05 09:00")).done).toBeNull();
    const again = [...night, p("3", "in", "2027-01-05 13:00"), p("4", "out", "2027-01-05 18:00")];
    expect(punchState(again, ms("2027-01-05 19:00")).done?.id).toBe("4");
  });

  it("上班不到 7 小時就按下班要再問一次;夜班不問", () => {
    const early = (events: PunchEvent[], now: string) => isEarlyOut(punchState(events, ms(now)), ms(now));
    const day = [p("1", "in", "2027-01-04 08:00"), p("2", "in", "2027-01-04 13:00", C2)];
    expect(early(day, "2027-01-04 14:00")).toBe(true);
    expect(early(day, "2027-01-04 17:00")).toBe(false);
    expect(early([p("1", "in", "2027-01-04 20:00")], "2027-01-05 01:00")).toBe(false);
  });

  it("忘了打上班卡:可以只打下班", () => {
    expect(main([], "2027-01-04 17:00").others.map((a) => a.type)).toEqual(["clock_out"]);
  });

  it("昨天忘了打下班:今天從頭開始,而且記得提醒", () => {
    const s = punchState([p("1", "in", "2027-01-04 08:00")], ms("2027-01-05 08:00"));
    expect(s.status).toBe("off");
    expect(s.forgotten?.id).toBe("1");
    expect(punchActions(s, C1)!.main.label).toBe("上班打卡");
  });

  it("夜班跨過午夜:還算上班中,可以下班,也可以重新上班", () => {
    const s = punchState([p("1", "in", "2027-01-04 20:00")], ms("2027-01-05 02:00"));
    expect(s).toMatchObject({ status: "on", overnight: true, forgotten: null });
    const a = punchActions(s, C1)!;
    expect([a.main.type, a.others[0].type]).toEqual(["clock_out", "clock_in"]);
    // 打了下班之後,不會說昨天忘了打
    const done = punchState([p("1", "in", "2027-01-04 20:00"), p("2", "out", "2027-01-05 02:00")], ms("2027-01-05 03:00"));
    expect(done.forgotten).toBeNull();
  });

  it("狀態的那一句", () => {
    const text = (e: PunchEvent[], now: string) => punchStatusText(punchState(e, ms(now)));
    expect(text([], "2027-01-04 08:00")).toBe("還沒打卡");
    expect(text([p("1", "in", "2027-01-04 08:02")], "2027-01-04 09:00")).toBe("08:02 已上班");
    expect(text([p("1", "in", "2027-01-04 08:02"), p("2", "out", "2027-01-04 17:03")], "2027-01-04 18:00")).toBe("17:03 已下班");
  });
});

describe("離線打卡的時間", () => {
  const now = ms("2027-01-04 12:00");

  it("記按下去的時間;手機時鐘快慢不影響", () => {
    const res = resolvePressedAt(at("2027-01-04 08:00"), at("2027-01-04 12:00"), now);
    expect(res.ok && res.at.toISOString()).toBe(at("2027-01-04 08:00"));
    // 手機慢了一小時:隔了四小時,還是從伺服器的現在往回推四小時
    const slow = resolvePressedAt(at("2027-01-04 07:00"), at("2027-01-04 11:00"), now);
    expect(slow.ok && slow.at.toISOString()).toBe(at("2027-01-04 08:00"));
    // 舊頁面沒帶時間 = 現在
    const none = resolvePressedAt(null, null, now);
    expect(none.ok && none.at.getTime()).toBe(now);
  });

  it("未來、超過七天、讀不出來的擋掉", () => {
    expect(resolvePressedAt(at("2027-01-04 13:00"), at("2027-01-04 12:00"), now).ok).toBe(false);
    expect(resolvePressedAt(at("2026-12-27 11:00"), at("2027-01-04 12:00"), now).ok).toBe(false);
    expect(resolvePressedAt("abc", at("2027-01-04 12:00"), now).ok).toBe(false);
    expect(resolvePressedAt(at("2027-01-04 08:00"), null, now).ok).toBe(false);
  });

  it("晚到五分鐘以上才叫補送;辦公室補登的不算", () => {
    const created_at = at("2027-01-04 08:00");
    expect(isLateSync({ created_at, received_at: at("2027-01-04 08:01") })).toBe(false);
    expect(isLateSync({ created_at, received_at: at("2027-01-04 12:00") })).toBe(true);
    expect(isLateSync({ created_at, received_at: at("2027-01-04 12:00"), source: "manual" })).toBe(false);
    expect(isLateSync({ created_at, received_at: null })).toBe(false);
  });

  it("手機裡的跟伺服器上的是同一張 → 只留一張", () => {
    const server = p("s1", "in", "2027-01-04 08:00", C1, { client_id: "k1" });
    const phone = p("k1", "in", "2027-01-04 08:00", C1, { client_id: "k1", pending: true });
    const other = p("k2", "out", "2027-01-04 07:00", C1, { client_id: "k2", pending: true });
    expect(mergePunches([server], [phone, other]).map((e) => e.id)).toEqual(["k2", "s1"]);
  });
});

describe("我的資料:一天一列", () => {
  it("跨日的下班卡算在上班那天;漏打的標出來;正在上班的不算漏", () => {
    const days = groupPunchDays(
      [
        p("1", "in", "2027-01-04 20:00"),
        p("2", "out", "2027-01-05 02:00"),
        p("3", "in", "2027-01-06 08:00"),
        p("4", "out", "2027-01-07 17:00"),
        p("5", "in", "2027-01-08 08:00", C1),
        p("6", "in", "2027-01-08 13:00", C2),
      ],
      ms("2027-01-08 15:00"),
    );
    expect(days.map((d) => [d.day, d.missingIn, d.missingOut, d.sites.length])).toEqual([
      ["2027-01-08", false, false, 2],
      ["2027-01-07", true, false, 1],
      ["2027-01-06", false, true, 1],
      ["2027-01-04", false, false, 1],
    ]);
  });
});

describe("固定打卡地點", () => {
  const ok = { id: "a", name: "辦公室", address: "", lat: 25, lng: 121, radius_m: 200, active: true };
  it("沒設、壞掉 → 沒有固定地點;一個壞的不影響其他的", () => {
    expect(parsePlaces(null)).toEqual([]);
    expect(parsePlaces([ok, { id: "b", name: "" }])).toEqual([ok]);
    // 停用、地址是後來加的欄位:以前存的照樣讀得到,算啟用中
    expect(parsePlaces([{ id: "c", name: "倉庫" }])).toEqual([
      { id: "c", name: "倉庫", address: "", lat: null, lng: null, radius_m: 200, active: true },
    ]);
  });
  it("同名、只有一半座標的不能存", () => {
    expect(PlacesSchema.safeParse([ok, { ...ok, id: "b" }]).success).toBe(false);
    expect(PlacesSchema.safeParse([{ ...ok, lng: null }]).success).toBe(false);
    // 停用的不佔名字
    expect(PlacesSchema.safeParse([{ ...ok, active: false }, { ...ok, id: "b" }]).success).toBe(true);
  });
});
