import { describe, expect, it } from "vitest";
import type { PermOverride } from "@/lib/perms/effective";
import {
  canAssignRole,
  canChangeRole,
  canResetPassword,
  canToggleActive,
  outranks,
  type PermSubject,
} from "@/lib/staff/manage-rules";

const ROLES = ["owner", "office_staff", "reviewer", "site_supervisor", "field_assistant"];
const NOT_OWNER = ROLES.filter((x) => x !== "owner");
const grant = (perm_key: string): PermOverride => ({ perm_key, effect: "grant" });
const deny = (perm_key: string): PermOverride => ({ perm_key, effect: "deny" });
const who = (role: string, ...overrides: PermOverride[]): PermSubject => ({ role, overrides });

const owner = who("owner");
const office = who("office_staff");
const officePay = who("office_staff", grant("payroll.money"));
/** 被關掉「人員管理」的助理 */
const officeLess = who("office_staff", deny("mod.staff"));

describe("帳號管理:不能透過這一頁拿到自己沒有的功能", () => {
  it("核定人角色只有核定人能給;其他角色助理可以給", () => {
    for (const r of ROLES) expect(canAssignRole(owner, r)).toBe(true);
    expect(canAssignRole(office, "owner")).toBe(false);
    for (const r of NOT_OWNER) expect(canAssignRole(office, r)).toBe(true);
  });

  it("自己有功能被關掉的助理,不能給「預設就有那個功能」的角色", () => {
    expect(canAssignRole(officeLess, "office_staff")).toBe(false);
    expect(canAssignRole(officeLess, "site_supervisor")).toBe(true);
    expect(canAssignRole(officeLess, "field_assistant")).toBe(true);
  });

  it("助理不能把任何人(含自己)改成核定人,也不能把核定人改掉;沒改角色一律可以", () => {
    for (const from of NOT_OWNER) expect(canChangeRole(office, from, "owner")).toBe(false);
    for (const to of NOT_OWNER) expect(canChangeRole(office, "owner", to)).toBe(false);
    for (const r of ROLES) expect(canChangeRole(office, r, r)).toBe(true);
    expect(canChangeRole(office, "site_supervisor", "field_assistant")).toBe(true);
    for (const from of ROLES) for (const to of ROLES) expect(canChangeRole(owner, from, to)).toBe(true);
  });

  it("outranks:核定人、有單獨打開而我沒有的、有我被關掉的", () => {
    expect(outranks(office, owner)).toBe(true);
    expect(outranks(officePay, owner)).toBe(true);
    expect(outranks(office, officePay)).toBe(true);
    expect(outranks(officePay, officePay)).toBe(false);
    expect(outranks(office, office)).toBe(false);
    expect(outranks(office, who("site_supervisor"))).toBe(false);
    expect(outranks(office, who("site_supervisor", grant("mod.dashboard")))).toBe(false); // 助理本來就有儀表板
    expect(outranks(office, who("site_supervisor", grant("mod.ask")))).toBe(true);
    expect(outranks(officeLess, office)).toBe(true);
    expect(outranks(officeLess, who("field_assistant"))).toBe(false);
    for (const t of [owner, officePay]) expect(outranks(owner, t)).toBe(false);
  });

  it("重設密碼:比自己多的人不行,自己的不受限", () => {
    expect(canResetPassword(office, owner, false)).toBe(false);
    expect(canResetPassword(office, officePay, false)).toBe(false);
    expect(canResetPassword(officePay, officePay, false)).toBe(true);
    expect(canResetPassword(office, office, false)).toBe(true);
    expect(canResetPassword(officeLess, office, true)).toBe(true);
    expect(canResetPassword(owner, owner, false)).toBe(true);
  });

  it("停用 / 啟用核定人只有核定人能做", () => {
    expect(canToggleActive("office_staff", "owner")).toBe(false);
    expect(canToggleActive("owner", "owner")).toBe(true);
    for (const r of NOT_OWNER) expect(canToggleActive("office_staff", r)).toBe(true);
  });
});
