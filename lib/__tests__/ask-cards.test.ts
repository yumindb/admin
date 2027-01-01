import { beforeEach, describe, expect, it, vi } from "vitest";
import type { SupabaseClient } from "@supabase/supabase-js";
import { CARD_TOOLS, CARD_TOOL_LABEL, prepareCard, type CardActor } from "@/lib/ask/action-cards";
import { ASK_TOOLS, runAskTool } from "@/lib/ask/tools";
import { effectivePerms } from "@/lib/perms/effective";
import type { LeaveForm } from "@/lib/leaves/data";
import type { UserRole } from "@/lib/types";

// 假單讀取走 service role,不經過這裡的假 Supabase
const leaves = vi.hoisted(() => ({ form: null as unknown, waiting: [] as string[] }));
vi.mock("@/lib/leaves/data", () => ({
  loadLeaveDetail: async () => (leaves.form ? { form: leaves.form, approvals: [], signers: [] } : null),
  loadWaitingLeaveIds: async (userId: string) => leaves.waiting.filter((w) => w === userId).map(() => LEAVE),
}));

/**
 * AI 問答確認卡（2026-12-16）：AI 只放卡片、不寫資料。
 * 這裡驗證「卡片放不放得出來」的預先檢查 — 不是最後一道防線（按下去的 server action 會再驗一次），
 * 但放出一張按了一定失敗的卡片會讓人困惑。
 */

type Row = Record<string, unknown>;

/** 最小的假 Supabase：select／eq／in／gte／lte／order／limit／maybeSingle，只讀不寫 */
function fakeDb(tables: Record<string, Row[]>): SupabaseClient & { writes: number } {
  let writes = 0;
  const from = (table: string) => {
    let rows = [...(tables[table] ?? [])];
    let head = false;
    const q = {
      select: (_cols?: string, opts?: { head?: boolean }) => {
        head = Boolean(opts?.head);
        return q;
      },
      eq: (c: string, v: unknown) => ((rows = rows.filter((r) => r[c] === v)), q),
      in: (c: string, vs: unknown[]) => ((rows = rows.filter((r) => vs.includes(r[c]))), q),
      gte: (c: string, v: string) => ((rows = rows.filter((r) => String(r[c]) >= v)), q),
      lte: (c: string, v: string) => ((rows = rows.filter((r) => String(r[c]) <= v)), q),
      order: () => q,
      limit: (n: number) => ((rows = rows.slice(0, n)), q),
      maybeSingle: async () => ({ data: rows[0] ?? null, error: null }),
      update: () => {
        writes++;
        return q;
      },
      insert: () => {
        writes++;
        return q;
      },
      delete: () => {
        writes++;
        return q;
      },
      then: (resolve: (v: unknown) => unknown) =>
        resolve({ data: head ? null : rows, error: null, count: rows.length }),
    };
    return q;
  };
  const db = { from, get writes() { return writes; } };
  return db as unknown as SupabaseClient & { writes: number };
}

/** 這個角色的人,個人設定可以多開或關掉幾項 */
function as(id: string, role: UserRole, change: { grant?: string[]; deny?: string[] } = {}): CardActor {
  const overrides = [
    ...(change.grant ?? []).map((perm_key) => ({ perm_key, effect: "grant" as const })),
    ...(change.deny ?? []).map((perm_key) => ({ perm_key, effect: "deny" as const })),
  ];
  return { id, role, perms: effectivePerms({ role, overrides }) };
}

const OWNER = as("00000000-0000-4000-8000-000000000001", "owner");
const OFFICE = as("00000000-0000-4000-8000-000000000002", "office_staff");
const SUP = "00000000-0000-4000-8000-000000000003";
const CASE = "10000000-0000-4000-8000-000000000001";
const LOG_APPROVE = "20000000-0000-4000-8000-000000000001";
const LOG_AUDIT = "20000000-0000-4000-8000-000000000002";
const LEAVE = "30000000-0000-4000-8000-000000000001";
const ITEM_U = "40000000-0000-4000-8000-000000000001";
const ITEM_U2 = "40000000-0000-4000-8000-000000000002";
const ITEM_NOPRICE = "40000000-0000-4000-8000-000000000003";

function db() {
  return fakeDb({
    cases: [
      { id: CASE, name: "許公館", code: "YM-2026-001", status: "active", company: null, location: "台北", client: null, started_at: "2026-11-01", expected_end: "2027-01-31", notes: null },
    ],
    daily_logs: [
      { id: LOG_APPROVE, case_id: CASE, log_date: "2026-12-15", status: "submitted", current_stage: "approve", supervisor_id: SUP, cases: { name: "許公館", code: "YM-2026-001" } },
      { id: LOG_AUDIT, case_id: CASE, log_date: "2026-12-16", status: "submitted", current_stage: "audit", supervisor_id: SUP, cases: { name: "許公館", code: "YM-2026-001" } },
    ],
    profiles: [{ id: SUP, full_name: "陳主任" }],
    case_work_items: [
      { id: ITEM_U, case_id: CASE, name: "追加插座", item_type: "unsigned", extra_contract_id: null, unit: "組", quantity: 4, unit_price: 1500, total_price: 6000 },
      { id: ITEM_U2, case_id: CASE, name: "追加燈具", item_type: "unsigned", extra_contract_id: null, unit: "組", quantity: 2, unit_price: 3000, total_price: 6000 },
      { id: ITEM_NOPRICE, case_id: CASE, name: "改管", item_type: "unsigned", extra_contract_id: null, unit: "式", quantity: 1, unit_price: null, total_price: null },
    ],
    field_reports: [],
  });
}

describe("確認卡工具", () => {
  it("每個工具都有進度文字，而且排在原本的工具後面（工具清單是快取前綴，順序固定）", () => {
    expect(CARD_TOOLS.map((t) => t.name).sort()).toEqual(Object.keys(CARD_TOOL_LABEL).sort());
    const names = ASK_TOOLS.map((t) => t.name);
    expect(names.slice(0, 4)).toEqual(["query_rows", "aggregate", "case_progress", "propose_new_case"]);
    expect(new Set(names).size).toBe(names.length);
  });

  it("不會有任何寫入", async () => {
    const d = db();
    await prepareCard(d, OWNER, "propose_reject_log", { log_id: LOG_APPROVE, reason: "照片不清楚" });
    await prepareCard(d, OWNER, "propose_case_status", { case_id: CASE, status: "closed" });
    await prepareCard(d, OWNER, "propose_extra_contract", { case_id: CASE, name: "追加", work_item_ids: [ITEM_U] });
    expect(d.writes).toBe(0);
  });
});

describe("退回日誌", () => {
  it("核定人只能退回待核定的", async () => {
    const ok = await prepareCard(db(), OWNER, "propose_reject_log", { log_id: LOG_APPROVE, reason: "照片不清楚" });
    expect(ok.ok).toBe(true);
    if (ok.ok && ok.card.kind === "reject_log") {
      expect(ok.card.supervisor).toBe("陳主任");
      expect(ok.card.caseName).toBe("許公館（YM-2026-001）");
    }
    const no = await prepareCard(db(), OWNER, "propose_reject_log", { log_id: LOG_AUDIT, reason: "x" });
    expect(no).toMatchObject({ ok: false });
  });

  it("助理只能退回待審核的", async () => {
    expect((await prepareCard(db(), OFFICE, "propose_reject_log", { log_id: LOG_AUDIT, reason: "x" })).ok).toBe(true);
    expect((await prepareCard(db(), OFFICE, "propose_reject_log", { log_id: LOG_APPROVE, reason: "x" })).ok).toBe(false);
  });

  it("沒有原因、id 不是 uuid 都不行", async () => {
    expect((await prepareCard(db(), OWNER, "propose_reject_log", { log_id: LOG_APPROVE, reason: " " })).ok).toBe(false);
    expect((await prepareCard(db(), OWNER, "propose_reject_log", { log_id: "許公館", reason: "x" })).ok).toBe(false);
  });
});

describe("假單", () => {
  const form = (over: Partial<LeaveForm> = {}) => ({
    id: LEAVE,
    applicant_id: SUP,
    applicant: "陳主任",
    leave_type: "annual",
    pay_type: "monthly",
    from: "2027-01-05",
    to: "2027-01-05",
    part: "am",
    startAt: "2027-01-05T00:00:00Z",
    endAt: "2027-01-05T04:00:00Z",
    days: 0.5,
    status: "pending",
    step: "deputy",
    over_limit: false,
    ...over,
  });
  const decide = (who: CardActor, decision = "approve", comment?: string) =>
    prepareCard(db(), who, "propose_leave_decision", { request_id: LEAVE, decision, ...(comment ? { comment } : {}) });
  beforeEach(() => {
    leaves.form = form();
    leaves.waiting = [OFFICE.id];
  });

  it("輪到他、或核定人才放卡；退回要有原因", async () => {
    expect((await decide(OFFICE)).ok).toBe(true);
    expect((await decide(OWNER)).ok).toBe(true);
    expect((await decide(as(SUP, "office_staff"))).ok).toBe(false);
    expect((await decide(OFFICE, "reject")).ok).toBe(false);
    expect((await decide(OFFICE, "reject", "日期不對")).ok).toBe(true);
  });

  it("期間、多久在伺服器排好", async () => {
    const r = await decide(OFFICE);
    expect(r.ok && r.card.kind === "leave_decision" && [r.card.leaveType, r.card.period, r.card.length]).toEqual([
      "特休",
      "1/5（二） 上午",
      "0.5 天",
    ]);
  });

  it("自己的、已處理的、還沒判定假別的都不放；超過天數的只能退回", async () => {
    expect((await decide(as(SUP, "owner"))).ok).toBe(false);
    leaves.form = form({ status: "approved" });
    expect((await decide(OWNER)).ok).toBe(false);
    leaves.form = form({ leave_type: "other" });
    expect((await decide(OWNER)).ok).toBe(false);
    leaves.form = form({ over_limit: true });
    expect((await decide(OFFICE)).ok).toBe(false);
    expect((await decide(OFFICE, "reject", "超過天數")).ok).toBe(true);
  });
});

describe("案件", () => {
  it("只列真的有變的欄位；完工日早於開工日擋下", async () => {
    const r = await prepareCard(db(), OWNER, "propose_case_update", {
      case_id: CASE,
      changes: { location: "台北", expected_end: "2027-02-28" },
    });
    expect(r.ok && r.card.kind === "case_update" && r.card.changes.map((c) => c.field)).toEqual(["expected_end"]);
    const bad = await prepareCard(db(), OWNER, "propose_case_update", { case_id: CASE, changes: { expected_end: "2026-10-01" } });
    expect(bad.ok).toBe(false);
    const same = await prepareCard(db(), OWNER, "propose_case_update", { case_id: CASE, changes: { location: "台北" } });
    expect(same.ok).toBe(false);
  });

  it("結案卡附檢查清單（未簽約、沒報價）", async () => {
    const r = await prepareCard(db(), OWNER, "propose_case_status", { case_id: CASE, status: "closed" });
    expect(r.ok && r.card.kind === "case_status" && r.card.checklist).toMatchObject({
      unsignedCount: 3,
      unquotedCount: 1,
      pendingLogCount: 2,
    });
  });

  it("已經是那個狀態就不放卡", async () => {
    expect((await prepareCard(db(), OWNER, "propose_case_status", { case_id: CASE, status: "active" })).ok).toBe(false);
  });
});

describe("合約外與追加合約", () => {
  it("沒單價的未簽約項目不能標記簽約", async () => {
    expect((await prepareCard(db(), OWNER, "propose_mark_signed", { work_item_id: ITEM_U, contract_note: "業主同意" })).ok).toBe(true);
    expect((await prepareCard(db(), OWNER, "propose_mark_signed", { work_item_id: ITEM_NOPRICE, contract_note: "業主同意" })).ok).toBe(false);
  });

  it("追加合約只收同案未綁合約的未簽約項目", async () => {
    const r = await prepareCard(db(), OFFICE, "propose_extra_contract", {
      case_id: CASE,
      name: "追加照明",
      work_item_ids: [ITEM_U, ITEM_U2],
      bundle_price: 11000,
    });
    expect(r.ok && r.card.kind === "extra_contract" && r.card.items).toHaveLength(2);
    const other = await prepareCard(db(), OFFICE, "propose_extra_contract", {
      case_id: "10000000-0000-4000-8000-000000000009",
      name: "x",
      work_item_ids: [ITEM_U],
    });
    expect(other.ok).toBe(false);
  });

  it("現場人員不能新增合約外項目", async () => {
    const fa = as(SUP, "field_assistant");
    expect((await prepareCard(db(), fa, "propose_extra_item", { case_id: CASE, kind: "unsigned", name: "改管" })).ok).toBe(false);
  });
});

describe("卡片照這個人現在的權限放,不只看角色", () => {
  it("被關掉「簽核」的助理不能退回日誌、不能批簽;被關掉「新增、編輯案件」的不能改案件", async () => {
    const noSign = as(OFFICE.id, "office_staff", { deny: ["mod.approvals"] });
    expect((await prepareCard(db(), OFFICE, "propose_reject_log", { log_id: LOG_AUDIT, reason: "x" })).ok).toBe(true);
    expect((await prepareCard(db(), noSign, "propose_reject_log", { log_id: LOG_AUDIT, reason: "x" })).ok).toBe(false);
    expect((await prepareCard(db(), noSign, "prepare_batch_approval", { log_ids: [LOG_AUDIT] })).ok).toBe(false);
    const noCase = as(OFFICE.id, "office_staff", { deny: ["cases.manage"] });
    expect((await prepareCard(db(), noCase, "propose_case_status", { case_id: CASE, status: "paused" })).ok).toBe(false);
  });

  it("單獨打開「新增、編輯案件」的主任可以改案件狀態", async () => {
    const sup = as(SUP, "site_supervisor", { grant: ["cases.manage"] });
    expect((await prepareCard(db(), as(SUP, "site_supervisor"), "propose_case_status", { case_id: CASE, status: "paused" })).ok).toBe(false);
    expect((await prepareCard(db(), sup, "propose_case_status", { case_id: CASE, status: "paused" })).ok).toBe(true);
  });

  it("查資料:看不到的功能,問 AI 也查不到;不知道是誰在問就什麼都不給", async () => {
    const ask = (actor: CardActor | undefined, table: string, select: string[]) =>
      runAskTool(db(), "query_rows", { table, select }, { hasAttachment: false, canCreateCase: false, actor });
    const field = as(SUP, "field_assistant", { grant: ["mod.ask"] });
    expect((await ask(field, "case_work_items", ["name", "unit_price"])).isError).toBe(true);
    expect((await ask(field, "daily_logs", ["log_date"])).isError).toBe(true);
    expect((await ask(field, "field_reports", ["note"])).isError).toBe(false);
    expect((await ask(OWNER, "case_work_items", ["name", "unit_price"])).isError).toBe(false);
    expect((await ask(undefined, "cases", ["name"])).isError).toBe(true);
  });
});

describe("批簽與下載", () => {
  it("批簽只收他關卡的日誌，簽名不在卡片裡", async () => {
    const r = await prepareCard(db(), OWNER, "prepare_batch_approval", { log_ids: [LOG_APPROVE, LOG_AUDIT] });
    expect(r.ok && r.card.kind === "batch_approve" && r.card.logs.map((l) => l.id)).toEqual([LOG_APPROVE]);
    expect(r.ok && r.aiNote.not_in_his_stage).toBe(1);
  });

  it("日誌 PDF 只打包已核定的", async () => {
    const r = await prepareCard(db(), OWNER, "prepare_download", { what: "log_pdfs", case_id: CASE, from: "2026-12-01", to: "2026-12-31" });
    expect(r.ok).toBe(false); // 兩份都還在簽核中
  });

  it("月報要給年月", async () => {
    expect((await prepareCard(db(), OWNER, "prepare_download", { what: "case_monthly", case_id: CASE })).ok).toBe(false);
    expect((await prepareCard(db(), OWNER, "prepare_download", { what: "case_monthly", case_id: CASE, year: 2026, month: 12 })).ok).toBe(true);
  });
});

describe("經過 runAskTool", () => {
  it("卡片放出來時給 AI 的結果說「還沒執行」，卡片另外送", async () => {
    const out = await runAskTool(db(), "propose_reject_log", { log_id: LOG_APPROVE, reason: "照片不清楚" }, {
      hasAttachment: false,
      canCreateCase: true,
      actor: OWNER,
    });
    expect(out.isError).toBe(false);
    expect(out.card?.kind).toBe("reject_log");
    expect(out.content).toContain("還沒有執行");
  });

  it("沒有提問者資訊就不放卡", async () => {
    const out = await runAskTool(db(), "propose_reject_log", { log_id: LOG_APPROVE, reason: "x" });
    expect(out.isError).toBe(true);
    expect(out.card).toBeUndefined();
  });
});
