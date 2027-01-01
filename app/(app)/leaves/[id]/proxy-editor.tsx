"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import { updateLeaveProxyAction } from "../actions";

/** 換人 / 取消代送日誌的人(migration-2.43)。存檔後新的、原本的兩個人都會收到通知 */
export function ProxyEditor({
  requestId,
  currentProxyId,
  candidates,
}: {
  requestId: string;
  currentProxyId: string | null;
  candidates: { id: string; name: string }[];
}) {
  const router = useRouter();
  const [value, setValue] = useState(currentProxyId ?? "");
  const [error, setError] = useState<string | null>(null);
  const [isPending, startTransition] = useTransition();
  const dirty = value !== (currentProxyId ?? "");

  function save() {
    setError(null);
    startTransition(async () => {
      const res = await updateLeaveProxyAction({
        requestId,
        proxyId: value || null,
      });
      if (!res.ok) {
        setError(res.error);
        return;
      }
      toast.success(value ? "已更新，也通知對方了" : "已取消");
      router.refresh();
    });
  }

  return (
    <div>
      <label
        htmlFor="leave-proxy-edit"
        className="mb-2 block text-sm font-medium text-foreground"
      >
        {currentProxyId ? "換人" : "指定一位現場人員"}
      </label>
      <div className="flex flex-col gap-2 sm:flex-row">
        <select
          id="leave-proxy-edit"
          value={value}
          onChange={(e) => setValue(e.target.value)}
          className="block h-12 w-full rounded-md border border-border bg-white px-3 text-base outline-none focus-visible:border-accent focus-visible:ring-2 focus-visible:ring-accent/30 sm:flex-1"
        >
          <option value="">不指定</option>
          {candidates.map((c) => (
            <option key={c.id} value={c.id}>
              {c.name}
            </option>
          ))}
        </select>
        <button
          type="button"
          onClick={save}
          disabled={!dirty || isPending}
          className="inline-flex h-12 shrink-0 items-center justify-center rounded-md bg-primary px-5 text-base font-medium text-primary-foreground transition-colors hover:bg-primary/90 disabled:cursor-not-allowed disabled:opacity-50"
        >
          {isPending ? "儲存中…" : "儲存"}
        </button>
      </div>
      {error && (
        <p className="mt-2 rounded-md border border-border border-l-4 border-l-destructive bg-card px-3 py-2 text-sm text-destructive">
          {error}
        </p>
      )}
    </div>
  );
}
