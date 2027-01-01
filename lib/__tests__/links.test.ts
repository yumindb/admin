import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { links } from "../links";

/**
 * 站內連結的輸出要跟改寫前各處手拼的字串一字不差 —
 * 通知裡存的連結、LINE 按鈕、redirect、revalidatePath 都吃這些字串。
 */
describe("links", () => {
  const id = "11111111-2222-3333-4444-555555555555";

  it("每個函式的輸出", () => {
    expect(links.case(id)).toBe(`/cases/${id}`);
    expect(links.caseEdit(id)).toBe(`/cases/${id}/edit`);
    expect(links.caseImport(id)).toBe(`/cases/${id}/import`);

    expect(links.log(id)).toBe(`/logs/${id}`);
    expect(links.log(id, "approval-trail")).toBe(`/logs/${id}#approval-trail`);
    expect(links.log(id, "edit-trail")).toBe(`/logs/${id}#edit-trail`);
    expect(links.logEdit(id)).toBe(`/logs/${id}/edit`);
    expect(links.logNew({ case: id })).toBe(`/logs/new?case=${id}`);
    expect(links.logNew({ from: id })).toBe(`/logs/new?from=${id}`);
    expect(links.logNew({ leave: id })).toBe(`/logs/new?leave=${id}`);
    expect(links.logsOfCase(id)).toBe(`/logs?case=${id}`);

    expect(links.approval(id)).toBe(`/approvals/${id}`);
    expect(links.approvalsPreselect([id, id])).toBe(`/approvals?select=${id},${id}`);

    expect(links.fieldReport(id)).toBe(`/field-reports/${id}`);
    expect(links.fieldReportEdit(id)).toBe(`/field-reports/${id}?edit=1`);
    expect(links.fieldReportNew(id)).toBe(`/field-reports/new?case=${id}`);

    expect(links.leave(id)).toBe(`/leaves/${id}`);
    expect(links.overtime(id)).toBe(`/overtime/${id}`);
    expect(links.overtimeMonth("2027-01")).toBe("/overtime?view=all&month=2027-01");
    expect(links.request(id)).toBe(`/requests/${id}`);
    expect(links.leaving(id)).toBe(`/leaving/${id}`);
    expect(links.onboarding(id)).toBe(`/onboarding/${id}`);
    expect(links.join("ab12")).toBe("/join/ab12");
    expect(links.onboardingPaper(id, "job")).toBe(`/onboarding/${id}/paper/job`);
    expect(links.onboardingFile(id, "id1")).toBe(`/onboarding/${id}/file/id1`);
    expect(links.employeeDetails(id)).toBe(`/onboarding/people/${id}`);
    expect(links.employeeDetailsFile(id, "book")).toBe(`/onboarding/people/${id}/file/book`);
    expect(links.hrDocument("job")).toBe("/onboarding/docs/job");
    expect(links.myPaper("job")).toBe("/me/papers/job");
    expect(links.certAgreement(id)).toBe(`/certs/${id}/agreement`);
    expect(links.certFile(id, 2)).toBe(`/certs/${id}/file/2`);
    expect(links.allowanceCheck(id)).toBe(`/requests?view=check&person=${id}`);

    expect(links.attendanceAt(id)).toBe(`/attendance?case=${id}`);
    expect(links.schedule("2026-12-07")).toBe("/schedule?week=2026-12-07");

    expect(links.payrollClose("2026-10")).toBe("/payroll/close?month=2026-10");
    expect(links.payrollItems("2026-10")).toBe("/payroll/items?month=2026-10");
    expect(links.financeApp("phil-2026-12-07")).toBe("/api/finance/app/phil-2026-12-07/index");
    expect(links.financeApp("phil-2026-12-07", { embed: true })).toBe(
      "/api/finance/app/phil-2026-12-07/index?embed=1",
    );
    expect(links.financeFile("babc123")).toBe("/api/finance/file/babc123");
    expect(links.payrollAttendance("2026-10")).toBe("/payroll/attendance?month=2026-10");
    expect(links.payrollAttendance("2026-10", "month")).toBe(
      "/payroll/attendance?month=2026-10&view=month",
    );
    expect(links.payrollHolidays(2027)).toBe("/payroll/holidays?year=2027");

    expect(links.reportAttendance({ case: id })).toBe(`/reports/attendance?case=${id}`);
    expect(links.reportAttendance({ user: id, from: "2026-12-01", to: "2026-12-01" })).toBe(
      `/reports/attendance?user=${id}&from=2026-12-01&to=2026-12-01`,
    );
    expect(links.reportWorkHours("2026-11")).toBe("/reports/work-hours?month=2026-11");
    expect(links.reportWorkHours("2026-11", null)).toBe("/reports/work-hours?month=2026-11");
    expect(links.reportWorkHours("2026-11", id)).toBe(`/reports/work-hours?month=2026-11&user=${id}`);

    expect(links.timeline(id)).toBe(`/system/timeline/${id}`);
  });

  it("每一條都是站內路徑", () => {
    const samples = [
      links.case(id),
      links.log(id, "edit-trail"),
      links.logNew({ leave: id }),
      links.approval(id),
      links.fieldReportEdit(id),
      links.leave(id),
      links.payrollAttendance("2026-10", "month"),
      links.timeline(id),
    ];
    for (const s of samples) expect(s).toMatch(/^\/[a-z]/);
  });
});

/**
 * 守門:links 已經有的那幾種連結,不要再手拼。
 * 新寫的程式一拼 `/logs/${id}` 這類字串,這個測試就會指出檔案與行數。
 */
describe("沒有人再手拼已經收進 links 的連結", () => {
  const root = join(__dirname, "..", "..");
  const HAND_BUILT = [
    /`\/cases\/\$\{[^`{}]+\}(\/edit|\/import)?`/,
    /`\/logs\/\$\{[^`{}]+\}(\/edit|#approval-trail|#edit-trail)?`/,
    /`\/logs\/new\?(case|from|leave)=\$\{[^`{}]+\}`/,
    /`\/logs\?case=\$\{[^`{}]+\}`/,
    /`\/approvals\/\$\{[^`{}]+\}`/,
    /`\/field-reports\/\$\{[^`{}]+\}(\?edit=1)?`/,
    /`\/field-reports\/new\?case=\$\{[^`{}]+\}`/,
    /`\/leaves\/\$\{[^`{}]+\}`/,
    /`\/overtime\/\$\{[^`{}]+\}`/,
    /`\/requests\/\$\{[^`{}]+\}`/,
    /`\/leaving\/\$\{[^`{}]+\}`/,
    /`\/onboarding\/\$\{[^`{}]+\}/,
    /`\/onboarding\/people\/\$\{[^`{}]+\}/,
    /`\/join\/\$\{[^`{}]+\}/,
    /`\/certs\/\$\{[^`{}]+\}/,
    /`\/attendance\?case=\$\{[^`{}]+\}`/,
    /`\/schedule\?week=\$\{[^`{}]+\}`/,
    /`\/payroll\/(close|items|attendance)\?month=\$\{[^`{}]+\}(&view=month)?`/,
    /`\/payroll\/holidays\?year=\$\{[^`{}]+\}`/,
    /`\/reports\/attendance\?case=\$\{[^`{}]+\}`/,
    /`\/system\/timeline\/\$\{[^`{}]+\}`/,
  ];

  function sourceFiles(dir: string): string[] {
    const out: string[] = [];
    for (const name of readdirSync(dir)) {
      if (name === "node_modules" || name === "__tests__" || name.startsWith(".")) continue;
      const full = join(dir, name);
      if (statSync(full).isDirectory()) out.push(...sourceFiles(full));
      else if (/\.(ts|tsx)$/.test(name)) out.push(full);
    }
    return out;
  }

  it("app / components / lib", () => {
    const found: string[] = [];
    for (const dir of ["app", "components", "lib"]) {
      for (const file of sourceFiles(join(root, dir))) {
        if (file.endsWith(join("lib", "links.ts"))) continue;
        readFileSync(file, "utf8")
          .split(/\r?\n/)
          .forEach((line, i) => {
            const code = line.replace(/\/\/.*$/, ""); // 註解裡舉例不算
            if (HAND_BUILT.some((re) => re.test(code))) {
              found.push(`${file.slice(root.length + 1).replace(/\\/g, "/")}:${i + 1}`);
            }
          });
      }
    }
    expect(found).toEqual([]);
  }, 30_000); // 讀幾百個檔,電腦忙的時候會超過預設的 5 秒
});
