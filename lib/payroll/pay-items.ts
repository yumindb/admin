/**
 * 薪資加減項(pay_items / employee_pay_items / pay_month_items,migration-2.45)。
 *
 * 老闆娘 Excel 下半部那一串:績效獎金、伙食津貼、技能加給、運動津貼、借支…
 *   - 目錄(pay_items):名稱 + 加項 / 扣項。不刪只停用;停用之後,每月固定的那幾筆就不再算進還沒結算的月份
 *     (當月單筆是有人特地記的,照算;已結算的月份是快照,不會變)。
 *   - 代墊款不進薪水(業主 2026-12):名稱含「代墊」的不能加,走請款。
 *   - 每月固定(employee_pay_items):一人一項一列,每個月都帶。
 *   - 當月單筆(pay_month_items):只算在那個薪資月份,同項目可以多筆。
 * 金額一律存正整數,加還是扣看項目的 kind。勞健保另外算(lib/payroll/insurance.ts),不在目錄裡。
 */

export type PayItemKind = "add" | "deduct";

export const PAY_ITEM_KIND_LABEL: Record<PayItemKind, string> = {
  add: "加項",
  deduct: "扣項",
};

export const PAY_ITEM_KINDS: PayItemKind[] = ["add", "deduct"];

export type PayItem = {
  id: string;
  name: string;
  kind: PayItemKind;
  sort_order: number;
  is_active: boolean;
};

/** 每月固定 */
export type RecurringPayItem = {
  id: string;
  user_id: string;
  item_id: string;
  amount: number;
  note: string | null;
};

/** 當月單筆 */
export type MonthPayItem = RecurringPayItem & {
  /** YYYY-MM:薪資月份(10 月的薪水 = 2026-10) */
  pay_month: string;
  request_id?: string | null;
};

export type PayLineScope = "recurring" | "month";

/** 畫面 / 月結上的一行:已經對到項目名稱與加減方向 */
export type PayLine = {
  /** recurring:xxx / month:xxx — React key 與編輯時找回原列 */
  key: string;
  scope: PayLineScope;
  id: string;
  item_id: string;
  name: string;
  kind: PayItemKind;
  amount: number;
  note: string | null;
  /** 哪張預支／津貼申請單來的;有值 = 只能從那張單改 */
  request_id?: string | null;
};

export function isPayItemKind(v: unknown): v is PayItemKind {
  return v === "add" || v === "deduct";
}

/** 不能放進目錄的名稱 → 要跟使用者說的話;可以放 = null */
export function payItemNameProblem(name: string): string | null {
  if (name.includes("勞健保") || name === "勞保" || name === "健保") {
    return "勞健保不用加在這裡 — 在每個人的「勞健保」那一行設定，系統會自動算";
  }
  if (name.includes("代墊")) return "代墊款不進薪水，請走請款";
  if (/預支|借支|預借/.test(name)) return "預支不用加在這裡，請本人到「預支與津貼」申請，核准後會自動扣回";
  return null;
}

/** 目錄排序:加項在前、扣項在後,同類照 sort_order、再照名稱 */
export function sortPayItems<T extends Pick<PayItem, "kind" | "sort_order" | "name">>(items: readonly T[]): T[] {
  return [...items].sort((a, b) => {
    if (a.kind !== b.kind) return a.kind === "add" ? -1 : 1;
    if (a.sort_order !== b.sort_order) return a.sort_order - b.sort_order;
    return a.name.localeCompare(b.name, "zh-Hant");
  });
}

/**
 * 某個人某個月的加減項明細:每月固定的在前、當月單筆在後,各自照目錄順序。
 * 對不到目錄的列(理論上不會有 — item_id 是 FK)直接略過,不讓一筆壞資料把整頁弄壞。
 */
export function buildPayLines(
  userId: string,
  items: readonly PayItem[],
  recurring: readonly RecurringPayItem[],
  monthItems: readonly MonthPayItem[],
): PayLine[] {
  const itemById = new Map(items.map((i) => [i.id, i]));
  const order = new Map(sortPayItems(items).map((i, idx) => [i.id, idx]));
  const live = recurring.filter((r) => itemById.get(r.item_id)?.is_active !== false);
  const toLines = (rows: readonly (RecurringPayItem & { request_id?: string | null })[], scope: PayLineScope): PayLine[] =>
    rows
      .filter((r) => r.user_id === userId && itemById.has(r.item_id))
      .map((r) => {
        const item = itemById.get(r.item_id)!;
        return {
          key: `${scope}:${r.id}`,
          scope,
          id: r.id,
          item_id: r.item_id,
          name: item.name,
          kind: item.kind,
          amount: r.amount,
          note: r.note,
          request_id: r.request_id ?? null,
        };
      })
      .sort((a, b) => (order.get(a.item_id) ?? 0) - (order.get(b.item_id) ?? 0));
  return [...toLines(live, "recurring"), ...toLines(monthItems, "month")];
}

export type PayLineTotals = {
  add: number;
  deduct: number;
  /** add − deduct(不含勞健保) */
  net: number;
};

export function payLineTotals(lines: readonly Pick<PayLine, "kind" | "amount">[]): PayLineTotals {
  let add = 0;
  let deduct = 0;
  for (const l of lines) {
    if (l.kind === "add") add += l.amount;
    else deduct += l.amount;
  }
  return { add, deduct, net: add - deduct };
}

/** 「+6,000」「−1,196」;0 不帶符號 */
export function formatSigned(n: number): string {
  const abs = Math.abs(Math.round(n)).toLocaleString("zh-TW");
  if (n > 0) return `+${abs}`;
  if (n < 0) return `−${abs}`;
  return "0";
}

/** YYYY-MM 往前 / 往後幾個月 */
export function shiftMonth(month: string, delta: number): string {
  const [y, m] = month.split("-").map(Number);
  const d = new Date(Date.UTC(y, m - 1 + delta, 1));
  return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, "0")}`;
}
