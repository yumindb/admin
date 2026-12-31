import { describe, expect, it } from "vitest";
import { ALL_ROLES } from "../modules";
import {
  JOB_LABEL,
  JOB_ROLES,
  TIERS,
  TIER_CAN,
  isJobRole,
  joinsEmployeesByDefault,
  linkBlock,
  makesSupervisorLoop,
  parseDuties,
  parseTier,
  supervisorIssue,
} from "../staff/employees";

describe("員工名冊的規則(lib/staff/employees.ts)", () => {
  it("每個角色都有職務名稱;新選的只有三種", () => {
    for (const role of ALL_ROLES) expect(JOB_LABEL[role], role).toBeTruthy();
    expect([...JOB_ROLES]).toEqual(["field_assistant", "site_supervisor", "office_staff"]);
    expect(isJobRole("owner")).toBe(false);
    expect(isJobRole(null)).toBe(false);
  });

  it("開帳號預設一起加進員工名冊:現場、主任、助理;核定人與審閱人不加", () => {
    expect(ALL_ROLES.filter(joinsEmployeesByDefault).sort()).toEqual([...JOB_ROLES].sort());
  });

  it("名下有薪資資料的員工,只有看得到薪資的人可以連到帳號(連了對方就看得到薪資單)", () => {
    expect(linkBlock({ hasPayData: true, managerHasPayroll: false })).toBe("no-payroll");
    expect(linkBlock({ hasPayData: true, managerHasPayroll: true })).toBeNull();
    expect(linkBlock({ hasPayData: false, managerHasPayroll: false })).toBeNull();
  });

  it("直屬主管不能繞成一圈(A→B→A,或隔幾層繞回來)", () => {
    // C 的主管是 B、B 的主管是 A
    const links = [
      { id: "A", supervisorId: null },
      { id: "B", supervisorId: "A" },
      { id: "C", supervisorId: "B" },
    ];
    expect(makesSupervisorLoop(links, "A", "B")).toBe(true);
    expect(makesSupervisorLoop(links, "A", "C")).toBe(true);
    expect(makesSupervisorLoop(links, "A", "A")).toBe(true);
    expect(makesSupervisorLoop(links, "C", "A")).toBe(false);
    // 資料裡本來就有一圈也不會卡住
    const broken = [{ id: "X", supervisorId: "Y" }, { id: "Y", supervisorId: "X" }];
    expect(makesSupervisorLoop(broken, "Z", "X")).toBe(false);
  });

  it("直屬主管離職、帳號停用、資料不見了都要標出來;沒有帳號的主管不算問題", () => {
    expect(supervisorIssue(undefined)).toBe("missing");
    expect(supervisorIssue({ isActive: false, account: null })).toBe("left");
    expect(supervisorIssue({ isActive: true, account: { isActive: false } })).toBe("account-off");
    expect(supervisorIssue({ isActive: true, account: { isActive: true } })).toBeNull();
    expect(supervisorIssue({ isActive: true, account: null })).toBeNull();
  });

  it("系統權限 1–4 都有說明;沒設定或認不得的當 1", () => {
    expect(TIERS.map((t) => parseTier(t))).toEqual([1, 2, 3, 4]);
    for (const t of TIERS) expect(TIER_CAN[t]).toBeTruthy();
    for (const bad of [undefined, null, 0, 5, "4"]) expect(parseTier(bad)).toBe(1);
  });

  it("協理、會計可以都是;認不得的丟掉", () => {
    expect(parseDuties(["accountant", "deputy", "boss"])).toEqual(["deputy", "accountant"]);
    expect(parseDuties(null)).toEqual([]);
  });
});
