"use client";

import { useState } from "react";
import { Banknote } from "lucide-react";
import { PayModal, PaySummary, todayTaipei } from "@/components/payroll/pay-modal";
import { getCompanyShort } from "@/lib/companies";
import { payProfileOn, type PayProfile } from "@/lib/payroll/pay-profiles";

export type PayOverviewRow = {
  id: string;
  full_name: string;
  role: string;
  company: string | null;
  history: PayProfile[];
};

const ROLE_LABEL: Record<string, string> = {
  owner: "核定人",
  reviewer: "審閱人",
  office_staff: "辦公室助理",
  site_supervisor: "工地主任",
  field_assistant: "現場人員",
};

/** 人員薪制:看每個人目前的薪制,按「設定 / 調整」直接在這裡改(不用繞去人員管理) */
export function PayOverview({ rows }: { rows: PayOverviewRow[] }) {
  const [editingId, setEditingId] = useState<string | null>(null);
  const editing = rows.find((r) => r.id === editingId) ?? null;
  const unsetCount = rows.filter((r) => r.history.length === 0).length;
  const today = todayTaipei();

  return (
    <>
      <div className="mb-3">
        <h2 className="flex items-center gap-2 text-lg font-semibold text-primary">
          <Banknote className="size-5" strokeWidth={1.75} />
          人員薪制
        </h2>
        <p className="mt-1 text-sm text-muted-foreground">
          啟用中的帳號 {rows.length} 位
          {unsetCount > 0 ? `，還有 ${unsetCount} 位沒設定` : "，全部都設定好了"}。
        </p>
      </div>

      <div className="overflow-x-auto rounded-md border border-border bg-card">
        <table className="w-full text-sm">
          <thead className="bg-background/60 text-left text-xs text-muted-foreground">
            <tr>
              <th className="px-4 py-2.5 font-medium">姓名</th>
              <th className="hidden px-4 py-2.5 font-medium md:table-cell">角色</th>
              <th className="hidden px-4 py-2.5 font-medium md:table-cell">公司</th>
              <th className="px-4 py-2.5 font-medium">目前薪制</th>
              <th className="hidden px-4 py-2.5 font-medium md:table-cell">生效日</th>
              <th className="px-4 py-2.5">
                <span className="sr-only">設定</span>
              </th>
            </tr>
          </thead>
          <tbody className="divide-y divide-divider">
            {rows.map((r) => {
              const unset = r.history.length === 0;
              return (
                <tr key={r.id} className="hover:bg-background/40">
                  <td className="whitespace-nowrap px-4 py-2 font-medium text-primary">
                    {r.full_name}
                    <span className="block text-xs font-normal text-muted-foreground md:hidden">
                      {ROLE_LABEL[r.role] ?? r.role}
                    </span>
                  </td>
                  <td className="hidden px-4 py-2 text-muted-foreground md:table-cell">
                    {ROLE_LABEL[r.role] ?? r.role}
                  </td>
                  <td className="hidden px-4 py-2 text-muted-foreground md:table-cell">
                    {getCompanyShort(r.company) || "—"}
                  </td>
                  <td className="px-4 py-2">
                    <PaySummary history={r.history} />
                  </td>
                  <td className="hidden px-4 py-2 text-muted-foreground md:table-cell">
                    {payProfileOn(r.history, today)?.effective_from ?? "—"}
                  </td>
                  <td className="px-4 py-2 text-right">
                    <button
                      type="button"
                      onClick={() => setEditingId(r.id)}
                      aria-label={`${unset ? "設定" : "調整"}${r.full_name}的薪制`}
                      className={`inline-flex min-h-11 items-center whitespace-nowrap rounded-md border px-3 text-sm transition-colors md:min-h-8 ${
                        unset
                          ? "border-primary bg-card font-medium text-primary hover:border-accent hover:text-accent"
                          : "border-border bg-card text-muted-foreground hover:border-accent hover:text-accent"
                      }`}
                    >
                      {unset ? "設定" : "調整"}
                    </button>
                  </td>
                </tr>
              );
            })}
            {rows.length === 0 && (
              <tr>
                <td colSpan={6} className="px-4 py-6 text-center text-muted-foreground">
                  沒有啟用中的人員
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </div>

      {editing && (
        <PayModal
          key={editing.id}
          person={{ id: editing.id, full_name: editing.full_name }}
          history={editing.history}
          onClose={() => setEditingId(null)}
        />
      )}
    </>
  );
}
