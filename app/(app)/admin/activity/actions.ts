"use server";

import * as XLSX from "xlsx";
import type { ExcelDownloadResult } from "@/app/(app)/cases/[id]/excel-actions";
import { moduleTitle } from "@/lib/admin/activity";
import { loadActivity } from "@/lib/admin/activity-query";
import { tryGetActor } from "@/lib/auth/require-role";
import { formatTW } from "@/lib/datetime";
import { modPerm } from "@/lib/modules";
import { hasPerm } from "@/lib/perms/server";
import { parseActivityParams } from "./params";

const MIME = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";

/** 照畫面上的篩選下載;一筆一列(不併),跟畫面的「筆」同一個算法。核定人與系統管理者 */
export async function exportActivityXlsxAction(query: Record<string, string>): Promise<ExcelDownloadResult> {
  const actor = await tryGetActor();
  if (!actor || !(await hasPerm(actor, modPerm("admin")))) return { ok: false, error: "沒有權限" };
  const params = parseActivityParams(query);
  try {
    const data = await loadActivity({ ...params, seesMoney: await hasPerm(actor, "payroll.money") });
    const rows = data.events.map((e) => [
      formatTW(e.at, {
        year: "numeric",
        month: "2-digit",
        day: "2-digit",
        hour: "2-digit",
        minute: "2-digit",
        second: "2-digit",
        hour12: false,
      }),
      data.whoOf(e),
      moduleTitle(e.module),
      e.action,
      data.nameOf(e),
      e.lines.join("\n"),
      e.problem ?? "",
    ]);
    const ws = XLSX.utils.aoa_to_sheet([["時間", "誰", "功能", "動作", "對象", "內容", "沒成功的原因"], ...rows]);
    ws["!cols"] = [20, 12, 14, 22, 30, 50, 30].map((wch) => ({ wch }));
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, ws, "網站動態");
    const buf = XLSX.write(wb, { type: "buffer", bookType: "xlsx" }) as Buffer;
    const today = new Date().toLocaleDateString("en-CA", { timeZone: "Asia/Taipei" });
    const range = params.days === 1 ? "當天" : `近${params.days}天`;
    return {
      ok: true,
      dataUrl: `data:${MIME};base64,${buf.toString("base64")}`,
      fileName: `網站動態_${today}_${range}.xlsx`,
    };
  } catch (e) {
    console.error("[activity] 下載失敗", e);
    return { ok: false, error: "下載失敗，請再試一次" };
  }
}
