import { tryGetActor } from "@/lib/auth/require-role";
import { fetchAllRows } from "@/lib/db/fetch-all";
import { hasPerm } from "@/lib/perms/server";
import { createServiceClient } from "@/lib/supabase/server";
import {
  claimsFromDocs,
  summarizeClaims,
  unlinkedClaimSites,
  type ClaimsSummary,
} from "./claims-summary";
import { FINANCE_PERM } from "./config";

/**
 * 案件頁的「付款給廠商」:讀財務系統的廠商請款,算出這個案件的合計(算法在 claims-summary.ts)。
 *
 * 財務的資料表一般登入者碰不到,這裡用 service role 讀 — 所以**自己先驗權限**(mod.finance),
 * 不靠呼叫的人記得驗。沒有權限、財務系統在這個環境沒開、資料表還沒建 → 一律回 null(畫面什麼都不顯示)。
 *
 * 只讀、不寫。每開一次案件頁(有財務權限的人)多兩個查詢:全部的廠商請款、全部的案件名稱。
 * 要讀全部而不是只讀這個案場的:他的資料用 jsonb 存、案場只是裡面的一個字串,而且預付款扣回要看整條請款線。
 *
 * 案件跟財務用**一模一樣的名稱**對(他的資料沒有案件 id)。對不到任何案件的案場名稱另外回(unlinked),
 * 畫面在這個案件沒有資料時列出來,讓人知道是名稱不一樣。
 */
export type CaseVendorPayments =
  | { ok: true; summary: ClaimsSummary; unlinked: string[] }
  | { ok: false };

function isNotReady(error: { code?: string } | null): boolean {
  return !!error && (error.code === "PGRST205" || error.code === "42P01");
}

export async function loadCaseVendorPayments(caseName: string): Promise<CaseVendorPayments | null> {
  const actor = await tryGetActor();
  if (!actor || !(await hasPerm(actor, FINANCE_PERM))) return null;
  try {
    const db = createServiceClient();
    const [docs, cases] = await Promise.all([
      fetchAllRows<{ collection: string; doc_id: string; data: unknown }>((from, to) =>
        db
          .from("finance_docs")
          .select("collection, doc_id, data")
          .in("collection", ["claims", "claimbook"])
          .eq("deleted", false)
          .order("collection", { ascending: true })
          .order("doc_id", { ascending: true })
          .range(from, to),
      ),
      fetchAllRows<{ name: string | null }>((from, to) =>
        db.from("cases").select("name").order("id", { ascending: true }).range(from, to),
      ),
    ]);
    if (isNotReady(docs.error as { code?: string } | null)) return null;
    if (docs.error) throw new Error(docs.error.message);
    if (cases.error) throw new Error(cases.error.message);
    const claims = claimsFromDocs(docs.data);
    return {
      ok: true,
      summary: summarizeClaims(claims, [caseName]),
      unlinked: unlinkedClaimSites(claims, cases.data.map((c) => c.name ?? "")),
    };
  } catch (e) {
    console.error("[finance] 讀案件的廠商請款失敗:", (e as Error).message);
    return { ok: false };
  }
}
