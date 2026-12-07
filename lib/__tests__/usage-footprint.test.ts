import { describe, expect, it } from "vitest";
import {
  BLOCK_DEDUPE_MS,
  BLOCK_MERGE_MS,
  BLOCK_MESSAGE_MAX,
  blockGroupKey,
  cleanBlockMessage,
  mergeBlockEvent,
  remainingQuota,
  softFailureFromFlight,
  textOfNode,
  toastMessage,
  type BlockEvent,
} from "../monitor/blocked";
import {
  VISIT_GAP_MS,
  buildSteps,
  groupIntoVisits,
  summarizeVisit,
  taipeiDayOf,
  taipeiDayRange,
  type Step,
  type TimelineEvent,
  requestStartedAt,
} from "../monitor/timeline";
import { cleanViewport } from "../monitor/feedback";

/**
 * 使用足跡(migration-2.47)的純邏輯:
 *   - 被擋住的訊息:文字整理、從 server action 回應認出「沒成功」、佇列去重 / 合併、速率上限
 *   - 足跡:事件 → 步驟 → 造訪(30 分鐘沒動靜切開)、摘要(停在哪、最後一步是什麼)
 */

describe("被擋住的訊息:文字整理", () => {
  it("空白收斂、去頭尾、過長截斷", () => {
    expect(cleanBlockMessage("  請先\n選案場  ")).toBe("請先 選案場");
    expect(cleanBlockMessage(null)).toBe("");
    expect(cleanBlockMessage("字".repeat(BLOCK_MESSAGE_MAX + 50))).toHaveLength(BLOCK_MESSAGE_MAX);
  });

  it("toast 的標題 / 說明是 React node 也取得出文字", () => {
    expect(textOfNode("儲存失敗")).toBe("儲存失敗");
    expect(textOfNode(404)).toBe("404");
    expect(textOfNode(["找不到 ", { props: { children: ["日誌", 3] } }])).toBe("找不到 日誌3");
    expect(textOfNode(() => "函式回傳的字")).toBe("函式回傳的字");
    expect(textOfNode(() => {
      throw new Error("x");
    })).toBe("");
    expect(textOfNode(null)).toBe("");
    expect(textOfNode(true)).toBe("");
    expect(toastMessage("送出失敗", "請檢查網路")).toBe("送出失敗 — 請檢查網路");
    expect(toastMessage("只有標題")).toBe("只有標題");
    expect(toastMessage(undefined, "只有說明")).toBe("只有說明");
  });

  it("同一句話換了 id / 數字仍歸成同一種(分組用的正規化)", () => {
    expect(blockGroupKey("案件 12345 已有 2026-12-07 的日誌")).toBe(blockGroupKey("案件 98765 已有 2026-12-08 的日誌"));
    expect(blockGroupKey("最多 5 張照片")).toBe(blockGroupKey("最多 10 張照片"));
    expect(blockGroupKey("找不到 9f1c2a3b-1111-4222-8333-444455556666")).toBe("找不到 <id>");
    expect(blockGroupKey("請先選案場")).not.toBe(blockGroupKey("請先選日期"));
  });
});

describe("從 server action 的回應認出「沒成功」", () => {
  const flight = (result: string, extra = "") =>
    [`0:{"a":"$@1","f":"","b":"development","q":"","i":false}`, `1:${result}`, extra].filter(Boolean).join("\n") + "\n";

  it("{ ok: false, error } → 取 error", () => {
    expect(softFailureFromFlight(flight('{"ok":false,"error":"請先選案場"}'))).toBe("請先選案場");
  });

  it("成功、沒有 ok 欄位、不是 Flight 的文字 → null", () => {
    expect(softFailureFromFlight(flight('{"ok":true,"id":"abc"}'))).toBeNull();
    expect(softFailureFromFlight(flight('{"rows":[{"ok":false,"error":"這是資料不是結果"}]}'))).toBeNull();
    expect(softFailureFromFlight('<html>"ok":false</html>')).toBeNull();
    expect(softFailureFromFlight("")).toBeNull();
    expect(softFailureFromFlight('0:{"a":"$@1"}\n1:{"ok":false,"error"')).toBeNull();
  });

  it("開發模式實際的回應:同一個 id 先來一列除錯資訊(1:D…),再來真正的值", () => {
    const text = ['0:{"a":"$@1","f":"","q":"","i":true,"b":"development"}', '1:D"$2"', '1:{"ok":false,"error":"目前密碼不正確"}', ""].join("\n");
    expect(softFailureFromFlight(text)).toBe("目前密碼不正確");
  });

  it("回傳值不在第 1 列也找得到(開發模式會夾除錯資訊)", () => {
    const text = ['2:{"name":"saveLogAction","env":"Server"}', '0:{"a":"$@3","f":"","b":"x"}', '3:{"ok":false,"error":"數量不能是負的"}'].join("\n");
    expect(softFailureFromFlight(text)).toBe("數量不能是負的");
  });

  it("只有欄位錯誤時取第一則;完全沒訊息給固定文字", () => {
    expect(softFailureFromFlight(flight('{"ok":false,"fieldErrors":{"username":["帳號已經有人用了"]}}'))).toBe("帳號已經有人用了");
    expect(softFailureFromFlight(flight('{"ok":false}'))).toBe("（操作沒成功，但沒有附訊息）");
  });

  it("Flight 跳脫的 $ 開頭字串還原;參照到別列的字串跟過去", () => {
    expect(softFailureFromFlight(flight('{"ok":false,"error":"$$100 以上才能送出"}'))).toBe("$100 以上才能送出");
    expect(softFailureFromFlight(flight('{"ok":false,"error":"$2"}', '2:"很長的訊息放在另一列"'))).toBe("很長的訊息放在另一列");
  });
});

describe("佇列:去重與合併", () => {
  const ev = (over: Partial<BlockEvent>): BlockEvent => ({
    kind: "toast",
    level: "error",
    message: "請先選案場",
    shown: true,
    path: "/logs/new",
    actionId: null,
    requestId: null,
    at: 1_000_000,
    ...over,
  });

  it("同一則提示短時間內重複只記一次", () => {
    const first = mergeBlockEvent([], ev({}));
    expect(first.accepted).toBe(true);
    const again = mergeBlockEvent(first.queue, ev({ at: 1_000_000 + BLOCK_DEDUPE_MS }));
    expect(again.accepted).toBe(false);
    expect(again.queue).toHaveLength(1);
  });

  it("隔久一點再跳同一句 = 他又試了一次,要記", () => {
    const first = mergeBlockEvent([], ev({}));
    const later = mergeBlockEvent(first.queue, ev({ at: 1_000_000 + BLOCK_DEDUPE_MS + 1 }));
    expect(later.accepted).toBe(true);
    expect(later.queue).toHaveLength(2);
  });

  it("「操作回沒成功」+「跳出同一句」合成一筆:保留操作資訊、標成有跳出提示", () => {
    const action = ev({ kind: "action", shown: false, actionId: "abc12345", requestId: "r1", at: 1_000_200 });
    const toastFirst = mergeBlockEvent([], ev({ level: "warning" }));
    const merged = mergeBlockEvent(toastFirst.queue, action);
    expect(merged.queue).toHaveLength(1);
    expect(merged.queue[0]).toMatchObject({
      kind: "action",
      shown: true,
      actionId: "abc12345",
      requestId: "r1",
      level: "warning",
      at: 1_000_000,
    });
    // 順序反過來(先收到操作結果)也一樣
    const reversed = mergeBlockEvent(mergeBlockEvent([], action).queue, ev({}));
    expect(reversed.queue).toHaveLength(1);
    expect(reversed.queue[0]).toMatchObject({ kind: "action", shown: true, actionId: "abc12345" });
  });

  it("不同訊息、或隔太久的不合併", () => {
    const action = ev({ kind: "action", shown: false, at: 1_000_000 });
    expect(mergeBlockEvent([action], ev({ message: "另一句話" })).queue).toHaveLength(2);
    expect(mergeBlockEvent([action], ev({ at: 1_000_000 + BLOCK_MERGE_MS + 1 })).queue).toHaveLength(2);
  });

  it("另一半已經送出去了:不再多記一筆", () => {
    const sent = [ev({ kind: "action", shown: false })];
    expect(mergeBlockEvent([], ev({ at: 1_000_500 }), sent).accepted).toBe(false);
    expect(mergeBlockEvent([], ev({ at: 1_000_000 + BLOCK_MERGE_MS + 1 }), sent).accepted).toBe(true);
  });

  it("不會改到傳進來的佇列", () => {
    const queue = [ev({})];
    mergeBlockEvent(queue, ev({ kind: "action", shown: false }));
    expect(queue[0].kind).toBe("toast");
  });
});

describe("速率上限", () => {
  it("還有額度就收,超過的丟掉", () => {
    expect(remainingQuota(0, 5, 60)).toBe(5);
    expect(remainingQuota(58, 5, 60)).toBe(2);
    expect(remainingQuota(60, 5, 60)).toBe(0);
    expect(remainingQuota(999, 5, 60)).toBe(0);
  });

  it("奇怪的輸入一律不收", () => {
    expect(remainingQuota(0, 0, 60)).toBe(0);
    expect(remainingQuota(0, -3, 60)).toBe(0);
    expect(remainingQuota(Number.NaN, 5, 60)).toBe(0);
    expect(remainingQuota(-10, 5, 60)).toBe(5);
  });
});

describe("問題回報:畫面大小", () => {
  it("只收「寬x高」", () => {
    expect(cleanViewport("390x844")).toBe("390x844");
    expect(cleanViewport(" 1920x1080 ")).toBe("1920x1080");
    expect(cleanViewport("390×844")).toBeNull();
    expect(cleanViewport("<script>")).toBeNull();
    expect(cleanViewport(null)).toBeNull();
  });
});

describe("足跡:步驟與造訪", () => {
  const T0 = Date.parse("2026-12-07T02:00:00Z"); // 台北 10:00
  const at = (minutes: number, seconds = 0) => new Date(T0 + minutes * 60_000 + seconds * 1000).toISOString();

  const req = (id: string, minutes: number, over: Partial<Extract<TimelineEvent, { type: "request" }>> = {}): TimelineEvent => ({
    type: "request",
    id,
    at: at(minutes),
    kind: "nav",
    route: "/logs",
    path: "/logs",
    actionName: null,
    durationMs: 300,
    status: "ok",
    device: "iPhone",
    requestId: `rid-${id}`,
    ...over,
  });
  const block = (id: string, minutes: number, over: Partial<Extract<TimelineEvent, { type: "block" }>> = {}): TimelineEvent => ({
    type: "block",
    id,
    at: at(minutes),
    kind: "toast",
    level: "error",
    shown: true,
    message: "請先選案場",
    route: "/logs/new",
    path: "/logs/new",
    actionName: null,
    requestId: null,
    ...over,
  });

  it("依時間排序;帶 request id 的擋住訊息 / 錯誤掛在那個請求底下", () => {
    const steps = buildSteps([
      block("b1", 2, { kind: "action", requestId: "rid-2", message: "數量不能是負的" }),
      req("2", 2, { kind: "action", actionName: "saveLogAction", route: "/logs/new" }),
      req("1", 0),
      { type: "error", id: "e1", at: at(2), source: "db", message: "儲存失敗", route: "/logs/new", path: null, actionName: null, requestId: "rid-2" },
      block("b2", 5),
    ]);
    expect(steps.map((s) => s.key)).toEqual(["request-1", "request-2", "block-b2"]);
    expect(steps[1].attached.map((a) => a.type).sort()).toEqual(["block", "error"]);
  });

  it("對不到請求的訊息自己成一步;時間壞掉的丟掉", () => {
    const steps = buildSteps([req("1", 0), block("b1", 1, { requestId: "rid-不存在" }), block("b2", 0, { at: "不是時間" })]);
    expect(steps.map((s) => s.key)).toEqual(["request-1", "block-b1"]);
  });

  it("相隔 30 分鐘以上切成另一次造訪;剛好不到就同一次", () => {
    const steps = buildSteps([req("1", 0), req("2", 10), req("3", 39, { requestId: "rid-3" }), req("4", 70), req("5", 71)]);
    const visits = groupIntoVisits(steps);
    expect(visits.map((v) => v.steps.length)).toEqual([3, 2]);
    expect(visits[0].start).toBe(at(0));
    expect(visits[0].end).toBe(at(39));
    expect(visits[1].start).toBe(at(70));
    // 39 → 70 相隔 31 分鐘;若剛好 30 分鐘也切開(>= 門檻)
    const exact = groupIntoVisits(buildSteps([req("1", 0), req("2", VISIT_GAP_MS / 60_000)]));
    expect(exact).toHaveLength(2);
    expect(groupIntoVisits([])).toEqual([]);
  });

  it("摘要:次數、停在哪一頁、最後一步被擋住", () => {
    const steps = buildSteps([
      req("1", 0, { kind: "page", route: "/logs", path: "/logs" }),
      req("2", 1, { route: "/logs/new", path: "/logs/new" }),
      req("3", 4, { kind: "action", actionName: "saveLogAction", route: "/logs/new", path: "/logs/new" }),
      block("b1", 4, { kind: "action", requestId: "rid-3" }),
      block("b2", 6),
    ]);
    const [visit] = groupIntoVisits(steps);
    const s = summarizeVisit(visit);
    expect(s).toMatchObject({ views: 2, actions: 1, blocks: 2, errors: 0, feedback: 0, ending: "blocked", device: "iPhone" });
    expect(s.lastStop).toEqual({ route: "/logs/new", path: "/logs/new", at: at(6) });
    expect(s.durationMs).toBe(6 * 60_000);
  });

  it("摘要:背景動作不算操作、也不蓋掉「最後一步」;請求失敗算錯誤", () => {
    const steps = buildSteps([
      req("1", 0, { kind: "action", actionName: "saveLogAction", status: "error" }),
      req("2", 1, { kind: "action", actionName: "refreshPhotoUrlsAction" }),
    ]);
    const [visit] = groupIntoVisits(steps);
    const isBackground = (step: Step) => step.main.type === "request" && step.main.actionName === "refreshPhotoUrlsAction";
    const s = summarizeVisit(visit, isBackground);
    expect(s).toMatchObject({ actions: 1, errors: 1, ending: "error" });
    expect(summarizeVisit(visit).actions).toBe(2);
  });

  it("摘要:最後送了問題回報", () => {
    const steps = buildSteps([
      req("1", 0),
      { type: "feedback", id: "f1", at: at(3), kind: "stuck", message: "按了沒反應", route: "/logs", path: "/logs", status: "new", viewport: "390x844", device: "iPhone" },
    ]);
    expect(summarizeVisit(groupIntoVisits(steps)[0])).toMatchObject({ feedback: 1, ending: "feedback" });
  });
});

describe("台北日期", () => {
  it("一天的起訖是台北 00:00 – 隔天 00:00", () => {
    expect(taipeiDayRange("2026-12-07")).toEqual({ from: "2026-12-06T16:00:00.000Z", to: "2026-12-07T16:00:00.000Z" });
    expect(taipeiDayRange("2026-13-45")).toBeNull();
    expect(taipeiDayRange("abc")).toBeNull();
  });

  it("UTC 深夜已經是台北隔天", () => {
    expect(taipeiDayOf("2026-12-06T17:30:00Z")).toBe("2026-12-07");
    expect(taipeiDayOf("2026-12-06T15:59:59Z")).toBe("2026-12-06");
  });
});

describe("requestStartedAt", () => {
  it("紀錄時間是回應送完的時間,扣掉耗時才是他按下去的時間", () => {
    expect(requestStartedAt("2026-12-07T02:54:06.333Z", 1700)).toBe("2026-12-07T02:54:04.633Z");
  });
  it("耗時不合理就不扣", () => {
    expect(requestStartedAt("2026-12-07T02:54:06.000Z", -5)).toBe("2026-12-07T02:54:06.000Z");
    expect(requestStartedAt("2026-12-07T02:54:06.000Z", 11 * 60_000)).toBe("2026-12-07T02:54:06.000Z");
    expect(requestStartedAt("2026-12-07T02:54:06.000Z", Number.NaN)).toBe("2026-12-07T02:54:06.000Z");
  });
  it("時間看不懂就原樣回傳", () => {
    expect(requestStartedAt("不是時間", 100)).toBe("不是時間");
  });
});
