import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { buildNav, type NavInput } from "../nav";

/**
 * 導覽列基準測試。
 *
 * fixtures/nav-baseline.json 是 2026-12-07 用「改寫前」的程式(每個角色一份寫死的清單)
 * 產生的:五個角色 + 不認得的角色 × 代理中 / 否 × 系統管理者 / 否 × 有 / 沒有待辦數字。
 * 之後導覽列不管怎麼重構,這份輸出(項目、順序、分組、名稱、紅色數字)都要一模一樣。
 *
 * 真的要改導覽列時:先改程式、確認差異是你要的,再用
 *   WRITE_NAV_BASELINE=1 npx vitest run lib/__tests__/nav.test.ts
 * 重產基準檔,並在 commit 訊息寫清楚改了什麼。
 */
const FIXTURE = join(__dirname, "fixtures", "nav-baseline.json");

const ROLES = [
  "field_assistant",
  "site_supervisor",
  "office_staff",
  "reviewer",
  "owner",
  "unknown_role",
] as const;

function cases(): { name: string; input: NavInput }[] {
  const out: { name: string; input: NavInput }[] = [];
  for (const role of ROLES) {
    for (const systemAdmin of [false, true]) {
      for (const proxyActive of [false, true]) {
        for (const [approvalsBadge, leavesBadge] of [
          [0, 0],
          [3, 2],
        ]) {
          out.push({
            name: `${role}|admin=${systemAdmin}|proxy=${proxyActive}|badges=${approvalsBadge},${leavesBadge}`,
            input: { role, systemAdmin, proxyActive, approvalsBadge, leavesBadge },
          });
        }
      }
    }
  }
  return out;
}

describe("導覽列:每個角色的輸出跟基準檔一模一樣", () => {
  const all = cases();

  if (process.env.WRITE_NAV_BASELINE === "1") {
    it("重產基準檔", () => {
      const data: Record<string, unknown> = {};
      for (const c of all) data[c.name] = buildNav(c.input);
      writeFileSync(FIXTURE, JSON.stringify(data, null, 2) + "\n");
    });
    return;
  }

  it("基準檔存在,而且涵蓋所有組合", () => {
    expect(existsSync(FIXTURE)).toBe(true);
    const baseline = JSON.parse(readFileSync(FIXTURE, "utf8"));
    expect(Object.keys(baseline).sort()).toEqual(all.map((c) => c.name).sort());
  });

  const baseline: Record<string, unknown> = existsSync(FIXTURE)
    ? JSON.parse(readFileSync(FIXTURE, "utf8"))
    : {};
  for (const c of all) {
    it(c.name, () => {
      // 過一次 JSON:基準檔裡沒有 undefined 的欄位
      expect(JSON.parse(JSON.stringify(buildNav(c.input)))).toEqual(baseline[c.name]);
    });
  }
});
