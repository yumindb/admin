import {
  financeDenied,
  financeGate,
  financeJson,
  isSameOrigin,
  loadFinanceUserNames,
} from "@/lib/finance/server";

/**
 * 文件裡記的使用者 id → 姓名(他的畫面上的「建檔:某某」)。
 * POST { ids: [uuid…] } → { names: { [id]: 姓名 } }。只回姓名。
 */
export const dynamic = "force-dynamic";

export async function POST(request: Request) {
  const gate = await financeGate();
  if (!gate.ok) return financeDenied(gate.status);
  if (!isSameOrigin(request)) return financeJson({ code: "invalid_request" }, 400);
  let ids: unknown;
  try {
    const text = await request.text();
    if (text.length > 20_000) return financeJson({ code: "invalid_request" }, 400);
    ids = (JSON.parse(text) as { ids?: unknown }).ids;
  } catch {
    return financeJson({ code: "invalid_request" }, 400);
  }
  if (!Array.isArray(ids) || ids.some((x) => typeof x !== "string")) {
    return financeJson({ code: "invalid_request" }, 400);
  }
  return financeJson({ names: await loadFinanceUserNames(ids as string[]) });
}
