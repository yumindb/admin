import { NextResponse, type NextRequest } from "next/server";
import { tryGetActor } from "@/lib/auth/require-role";
import { todayLocalDate } from "@/lib/daily-log";
import { buildYear, yearCsv } from "@/lib/payroll/year";
import { loadYear } from "@/lib/payroll/year-data";
import { hasPerm } from "@/lib/perms/server";
import { parseYear } from "../params";

/** 年度薪資總表下載(跟畫面同一份資料,多到職日、離職日,勞保與健保分開)。權限跟頁面一樣 */
export async function GET(req: NextRequest) {
  const actor = await tryGetActor();
  if (!actor || !(await hasPerm(actor, "payroll.totals"))) {
    return new NextResponse("沒有權限", { status: 404, headers: { "content-type": "text/plain; charset=utf-8" } });
  }
  const today = todayLocalDate();
  const q = req.nextUrl.searchParams;
  const { year, by } = parseYear({ year: q.get("year"), by: q.get("by") }, Number(today.slice(0, 4)));
  const { months, dates } = await loadYear(year, by, today);
  const name = `年度薪資總表_${year}_${by === "paid" ? "依發薪日" : "依工作月份"}.csv`;
  return new NextResponse(yearCsv(months, buildYear(months), dates), {
    headers: {
      "content-type": "text/csv; charset=utf-8",
      "content-disposition": `attachment; filename="payroll-${year}.csv"; filename*=UTF-8''${encodeURIComponent(name)}`,
      "cache-control": "private, no-store",
    },
  });
}
