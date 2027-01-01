import { describe, expect, it } from "vitest";
import {
  buildEvents,
  filterEvents,
  groupEvents,
  parseTarget,
  summarizeGroup,
  type ActivityEvent,
  type AuditRow,
  type RequestRow,
} from "../admin/activity";
import { AUDIT_TABLES, MONEY_TABLES, auditLines, auditSubject } from "../admin/audit-labels";
import { moduleByKey } from "../modules";

/** 網站動態:幾種紀錄合成一條時間軸(lib/admin/activity.ts) */
const A = "11111111-1111-4111-8111-111111111111";
const B = "22222222-2222-4222-8222-222222222222";
const CASE = "33333333-3333-4333-8333-333333333333";
const R1 = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const names: Record<string, string> = { [A]: "甲", [B]: "乙" };
const personName = (id: string) => names[id] ?? null;

const req = (p: Partial<RequestRow>): RequestRow => ({
  id: 1,
  occurred_at: "2026-12-21T02:00:00Z",
  request_id: R1,
  user_id: A,
  kind: "action",
  route: "/cases/[id]",
  path: `/cases/${CASE}`,
  action_name: "setPersonPermAction",
  status: "ok",
  ...p,
});
const audit = (p: Partial<AuditRow>): AuditRow => ({
  id: "x1",
  table_name: "case_work_items",
  action: "update",
  changed_at: "2026-12-21T02:00:00Z",
  changed_by: A,
  request_id: R1,
  changed_fields: ["unit_price"],
  before_values: { name: "油漆", unit_price: 100 },
  after_values: { name: "油漆", unit_price: 120 },
  ...p,
});
const build = (p: Partial<Parameters<typeof buildEvents>[0]>) =>
  buildEvents({ requests: [], audits: [], blocked: [], logins: [], personName, ...p });

describe("合在一起", () => {
  it("同一次操作改了什麼,掛在那次操作底下,不另外列", () => {
    const ev = build({ requests: [req({})], audits: [audit({})] });
    expect(ev).toHaveLength(1);
    expect(ev[0]).toMatchObject({ kind: "action", userId: A, module: "cases", target: `/cases/${CASE}` });
    expect(ev[0].lines).toEqual(["單價：100 → 120"]);
  });

  it("沒有 request_id 就分開列,就算時間一模一樣也不猜", () => {
    const ev = build({ requests: [req({})], audits: [audit({ request_id: null })] });
    expect(ev.map((e) => e.kind).sort()).toEqual(["action", "change"]);
  });

  it("留底寫著是別人改的,不算在這次操作裡", () => {
    const ev = build({ requests: [req({})], audits: [audit({ changed_by: B })] });
    expect(ev).toHaveLength(2);
    expect(ev.find((e) => e.kind === "change")!.userId).toBe(B);
  });

  it("沒記到是誰:看 updated_by,再沒有就是 null(不編一個名字)", () => {
    const [byColumn] = build({
      audits: [audit({ request_id: null, changed_by: null, after_values: { unit_price: 1, updated_by: B } })],
    });
    expect(byColumn.userId).toBe(B);
    const [nobody] = build({ audits: [audit({ request_id: null, changed_by: null })] });
    expect(nobody.userId).toBeNull();
  });

  it("被擋住的訊息寫在那次操作上;系統出錯另外講", () => {
    const blocked = [{ request_id: R1, message: "這份日誌已經核定" }];
    expect(build({ requests: [req({})], blocked })[0].problem).toBe("這份日誌已經核定");
    expect(build({ requests: [req({ status: "error" })] })[0].problem).toBe("系統發生錯誤");
  });

  it("背景動作與重複的登入動作不列;看頁面另外一種", () => {
    const ev = build({
      requests: [
        req({ id: 1, action_name: "loginAction" }),
        req({ id: 2, action_name: "loadChangelogAction" }),
        req({ id: 3, kind: "page", action_name: null }),
      ],
      logins: [
        { id: 1, attempted_at: "2026-12-21T01:00:00Z", success: true, userId: A, username: "a" },
        { id: 2, attempted_at: "2026-12-21T01:01:00Z", success: false, userId: null, username: "zz" },
      ],
    });
    expect(ev.map((e) => [e.kind, e.action])).toEqual([
      ["view", "看「案件詳情」"],
      ["login", "登入失敗"],
      ["login", "登入"],
    ]);
    expect(ev[1]).toMatchObject({ userId: null, whoText: "帳號「zz」", problem: "沒有這個帳號" });
  });

  it("程式記下的對象優先於當時所在的網址", () => {
    const [e] = build({ requests: [req({ path: "/cases/new", target: `/cases/${CASE}`, detail: "送出" })] });
    expect(e.target).toBe(`/cases/${CASE}`);
    expect(e.lines).toEqual(["送出"]);
  });

  it("網址 → 是哪一種東西", () => {
    expect(parseTarget(`/approvals/${CASE}`)).toEqual({ kind: "log", id: CASE });
    expect(parseTarget(`/accounts/${A}`)).toEqual({ kind: "person", id: A });
    // 2026-12-21 以前的網址,舊紀錄還在
    expect(parseTarget(`/admin/people/${A}`)).toEqual({ kind: "person", id: A });
    expect(parseTarget("/cases/new")).toBeNull();
    expect(parseTarget(null)).toBeNull();
  });
});

const ev = (minute: number, p: Partial<ActivityEvent>): ActivityEvent => ({
  id: `r${minute}-${p.userId ?? A}`,
  at: new Date(Date.UTC(2026, 11, 21, 2, minute)).toISOString(),
  userId: A,
  kind: "action",
  module: "cases",
  action: "改工項",
  target: `/cases/${CASE}`,
  targetText: null,
  lines: [],
  problem: null,
  ...p,
});
const newestFirst = (list: ActivityEvent[]) => [...list].sort((a, b) => Date.parse(b.at) - Date.parse(a.at));

describe("併成一列", () => {
  it("同一個人對同一個案件,相隔 10 分鐘內的連續動作併在一起(中間夾著別人的也一樣)", () => {
    const groups = groupEvents(
      newestFirst([ev(0, {}), ev(5, { userId: B }), ev(8, {}), ev(17, { action: "改單價" })]),
    );
    expect(groups.map((g) => [g.head.userId, g.events.length])).toEqual([
      [A, 3],
      [B, 1],
    ]);
    const s = summarizeGroup(groups[0], () => "某案");
    expect(s.actions).toEqual([
      { text: "改工項", n: 2 },
      { text: "改單價", n: 1 },
    ]);
    expect(s.targets).toEqual([{ path: `/cases/${CASE}`, text: "某案" }]);
  });

  it("對象是人的,一律連到他的權限頁(使用足跡核定人打不開)", () => {
    const [g] = groupEvents([ev(0, { kind: "view", target: `/system/timeline/${B}` })]);
    expect(summarizeGroup(g, () => "乙").targets).toEqual([{ path: `/accounts/${B}`, text: "乙" }]);
  });

  it("隔太久、成功與沒成功、不知道是誰的都不併", () => {
    expect(groupEvents(newestFirst([ev(0, {}), ev(11, {})]))).toHaveLength(2);
    expect(groupEvents(newestFirst([ev(0, {}), ev(1, { problem: "沒過" })]))).toHaveLength(2);
    expect(groupEvents(newestFirst([ev(0, { userId: null }), ev(1, { userId: null })]))).toHaveLength(2);
  });

  it("併不會漏掉任何一筆", () => {
    const list = newestFirst(Array.from({ length: 40 }, (_, i) => ev(i, { userId: i % 3 ? A : B })));
    expect(groupEvents(list).flatMap((g) => g.events)).toHaveLength(40);
  });
});

describe("篩選", () => {
  const list = [ev(0, {}), ev(1, { userId: B, module: "logs", action: "存日誌" }), ev(2, { kind: "view", action: "看「案件詳情」" })];
  const run = (f: Partial<Parameters<typeof filterEvents>[1]>) =>
    filterEvents(
      list,
      { show: "actions", module: "", user: "", q: "", ...f },
      () => "某案",
      (e) => names[e.userId ?? ""] ?? "",
    ).map((e) => e.action);

  it("預設不含看過的頁面", () => {
    expect(run({})).toEqual(["改工項", "存日誌"]);
    expect(run({ show: "all" })).toHaveLength(3);
  });
  it("人、功能、搜尋(每個字都要符合)", () => {
    expect(run({ user: B })).toEqual(["存日誌"]);
    expect(run({ module: "cases" })).toEqual(["改工項"]);
    expect(run({ q: "乙 日誌" })).toEqual(["存日誌"]);
    expect(run({ q: "乙 工項" })).toEqual([]);
  });
});

describe("留底 → 中文", () => {
  it("每張表都對到功能清單裡的功能;薪資金額的表都有標", () => {
    for (const [name, t] of Object.entries(AUDIT_TABLES)) expect(moduleByKey(t.module), name).toBeDefined();
    // 跟 audit_logs 的 RLS 同一份名單(migration-2.46)
    expect([...MONEY_TABLES].sort()).toEqual([
      "employee_certs",
      "employee_insurance",
      "employee_pay_items",
      "employee_pay_profiles",
      "grade_changes",
      "hr_requests",
      "leavings",
      "pay_month_items",
      "pay_slips",
    ]);
  });

  it("整包設定比第一層;系統自己填的欄位不列;角色與開關寫中文", () => {
    const row = {
      table_name: "app_settings",
      action: "update",
      changed_fields: ["value", "updated_by"],
      before_values: { key: "alerts.thresholds", value: { days: 3, note: "a" }, updated_by: A },
      after_values: { key: "alerts.thresholds", value: { days: 5, note: "a" }, updated_by: B },
    };
    expect(auditLines(row)).toEqual(["天數：3 → 5"]);
    expect(auditSubject(row, personName)).toBe("提醒天數");
    expect(
      auditLines({
        table_name: "profiles",
        action: "update",
        changed_fields: ["role", "is_active"],
        before_values: { role: "site_supervisor", is_active: true },
        after_values: { role: "office_staff", is_active: false },
      }),
    ).toEqual(["角色：工地主任 → 辦公室助理", "帳號：啟用 → 停用"]);
  });

  it("個人權限:寫出是誰、哪個權限", () => {
    const row = {
      table_name: "user_perm_overrides",
      action: "delete",
      changed_fields: null,
      before_values: { user_id: A, perm_key: "mod.finance", effect: "grant" },
      after_values: null,
    };
    expect(auditSubject(row, personName)).toBe("甲 財務系統");
    expect(auditLines(row)).toEqual([]);
  });
});
