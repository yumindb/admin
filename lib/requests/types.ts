import { ALLOWANCES, type AllowanceKey } from "./allowance";

/** 預支、津貼共用的型別與中文(client 也用,不能碰資料庫) */

export type RequestKind = "advance" | "allowance";
export type RequestStatus = "pending" | "approved" | "paid" | "rejected" | "cancelled";
export type RequestStep = "accountant" | "deputy" | "owner";

export const REQUEST_STEPS: RequestStep[] = ["accountant", "deputy", "owner"];
export const REQUEST_STEP_LABEL: Record<RequestStep, string> = {
  accountant: "會計",
  deputy: "協理",
  owner: "核定人",
};

export function requestTitle(r: { kind: RequestKind; allowance: AllowanceKey | null }): string {
  if (r.kind === "advance") return "預支薪水";
  return ALLOWANCES.find((a) => a.key === r.allowance)?.name ?? "津貼";
}
