"use client";

import { useState } from "react";
import { toast } from "sonner";
import { switchTestAccountAction } from "@/app/(app)/test-account-actions";
import { TEST_ACCOUNTS } from "@/lib/test-accounts";

/** 同一個角色的排在一起 */
const GROUPS = [...new Set(TEST_ACCOUNTS.map((a) => a.role))].map((role) => ({
  role,
  accounts: TEST_ACCOUNTS.filter((a) => a.role === role),
}));

/**
 * 測試站最上面那一條「切換身分」— 只有測試帳號登入時才出現(app/(app)/layout.tsx)。
 * 選了就換,整頁重新載入到那個人的首頁;原本的畫面狀態不帶過去。
 */
export function TestAccountBar({ current }: { current: string }) {
  const [target, setTarget] = useState<string | null>(null);

  const go = async (username: string) => {
    if (username === current) return;
    setTarget(username);
    try {
      const res = await switchTestAccountAction(username);
      if (res.ok) {
        // 換了帳號:一定要整頁重載,不能沿用上一個人的快取
        window.location.assign("/");
        return;
      }
      toast.error(res.error);
    } catch {
      toast.error("現在切換不了，請確認網路後再試一次");
    }
    setTarget(null);
  };

  return (
    <div className="flex items-center gap-3 border-b border-border bg-card px-4 py-1.5 text-sm md:justify-end md:px-6 lg:px-8 print:hidden">
      <label htmlFor="test-account" className="shrink-0 font-medium">
        切換身分
      </label>
      <select
        id="test-account"
        value={target ?? current}
        disabled={target !== null}
        onChange={(e) => void go(e.target.value)}
        className="h-11 min-w-0 flex-1 rounded-md border border-border bg-white px-3 text-base focus:border-primary focus:outline-none md:h-9 md:w-64 md:flex-none md:text-sm"
      >
        {GROUPS.map((g) => (
          <optgroup key={g.role} label={g.role}>
            {g.accounts.map((a) => (
              <option key={a.username} value={a.username}>
                {a.name}（{a.role}）
              </option>
            ))}
          </optgroup>
        ))}
      </select>
      <span role="status" className={target ? "shrink-0 text-muted-foreground" : "sr-only"}>
        {target ? "切換中…" : ""}
      </span>
    </div>
  );
}
