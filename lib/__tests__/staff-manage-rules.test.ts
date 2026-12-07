import { describe, expect, it } from "vitest";
import {
  canAssignRole,
  canChangeRole,
  canResetPassword,
  canToggleActive,
  outranks,
} from "@/lib/staff/manage-rules";

const ROLES = ["owner", "office_staff", "reviewer", "site_supervisor", "field_assistant"];

const owner = { role: "owner", hasPayroll: true };
const office = { role: "office_staff", hasPayroll: false };
const officePay = { role: "office_staff", hasPayroll: true };

const tOwner = { role: "owner", canManagePayroll: false };
const tOffice = { role: "office_staff", canManagePayroll: false };
const tOfficePay = { role: "office_staff", canManagePayroll: true };
const tSupervisor = { role: "site_supervisor", canManagePayroll: false };

describe("人員管理:不能透過 /staff 拿到比自己大的權限", () => {
  it("新增 / 指派核定人只有核定人能做,其他角色助理照舊可以指派", () => {
    for (const r of ROLES) expect(canAssignRole("owner", r)).toBe(true);
    expect(canAssignRole("office_staff", "owner")).toBe(false);
    for (const r of ROLES.filter((x) => x !== "owner")) {
      expect(canAssignRole("office_staff", r)).toBe(true);
    }
  });

  it("助理不能把任何人(含自己)改成核定人,也不能把核定人改掉", () => {
    for (const from of ROLES.filter((x) => x !== "owner")) {
      expect(canChangeRole("office_staff", from, "owner")).toBe(false);
    }
    for (const to of ROLES.filter((x) => x !== "owner")) {
      expect(canChangeRole("office_staff", "owner", to)).toBe(false);
    }
  });

  it("沒改角色一律可以(助理還是能改核定人的姓名 / 電話)", () => {
    for (const r of ROLES) expect(canChangeRole("office_staff", r, r)).toBe(true);
  });

  it("助理之間、對主任 / 現場人員 / 審閱人的角色調整照舊", () => {
    expect(canChangeRole("office_staff", "site_supervisor", "field_assistant")).toBe(true);
    expect(canChangeRole("office_staff", "field_assistant", "office_staff")).toBe(true);
    expect(canChangeRole("office_staff", "reviewer", "site_supervisor")).toBe(true);
  });

  it("核定人什麼都能改", () => {
    for (const from of ROLES) for (const to of ROLES) {
      expect(canChangeRole("owner", from, to)).toBe(true);
    }
  });

  it("outranks:核定人、以及有薪資權限的助理(對沒有薪資權限的助理而言)", () => {
    expect(outranks(office, tOwner)).toBe(true);
    expect(outranks(officePay, tOwner)).toBe(true);
    expect(outranks(office, tOfficePay)).toBe(true);
    expect(outranks(officePay, tOfficePay)).toBe(false);
    expect(outranks(office, tOffice)).toBe(false);
    expect(outranks(office, tSupervisor)).toBe(false);
    expect(outranks(owner, tOwner)).toBe(false);
    expect(outranks(owner, tOfficePay)).toBe(false);
  });

  it("旗標留在非助理身上不算(那個人當下沒有薪資權限)", () => {
    expect(outranks(office, { role: "site_supervisor", canManagePayroll: true })).toBe(false);
  });

  it("重設密碼:助理不能重設核定人、也不能重設有薪資權限的助理;自己的不受限", () => {
    expect(canResetPassword(office, tOwner, false)).toBe(false);
    expect(canResetPassword(officePay, tOwner, false)).toBe(false);
    expect(canResetPassword(office, tOfficePay, false)).toBe(false);
    expect(canResetPassword(officePay, tOfficePay, false)).toBe(true);
    expect(canResetPassword(office, tOffice, false)).toBe(true);
    expect(canResetPassword(office, tSupervisor, false)).toBe(true);
    expect(canResetPassword(officePay, tOfficePay, true)).toBe(true);
    expect(canResetPassword(owner, tOwner, false)).toBe(true);
  });

  it("停用 / 啟用核定人只有核定人能做", () => {
    expect(canToggleActive("office_staff", "owner")).toBe(false);
    expect(canToggleActive("owner", "owner")).toBe(true);
    for (const r of ROLES.filter((x) => x !== "owner")) {
      expect(canToggleActive("office_staff", r)).toBe(true);
    }
  });
});
