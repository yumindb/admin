import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { accountMismatch, splitByAccount } from "@/lib/offline-account";
import {
  clearRememberedSig,
  readRememberedSig,
  writeRememberedSig,
} from "@/lib/remembered-signature";

describe("離線佇列依帳號分開", () => {
  it("分成自己的、沒記是誰的、別人的", () => {
    const rows = [
      { id: "1", account_id: "A" },
      { id: "2", account_id: "B" },
      { id: "3" },
      { id: "4", account_id: "A" },
    ];
    const ids = (r: { id: string }[]) => r.map((x) => x.id);
    const a = splitByAccount(rows, "A");
    expect([ids(a.mine), ids(a.unclaimed), ids(a.others)]).toEqual([["1", "4"], ["3"], ["2"]]);
  });

  it("頁面帶來的帳號跟登入的人不同才拒絕;舊頁面沒帶的照收", () => {
    expect(accountMismatch("A", "B")).toMatchObject({ ok: false, accountMismatch: true });
    expect(accountMismatch("A", "A")).toBeNull();
    expect(accountMismatch(undefined, "B")).toBeNull();
    expect(accountMismatch(null, "B")).toBeNull();
    expect(accountMismatch("", "B")).toBeNull();
  });
});

describe("記住的簽名依帳號分開", () => {
  const store = new Map<string, string>();
  beforeEach(() => {
    store.clear();
    vi.stubGlobal("window", {
      localStorage: {
        getItem: (k: string) => store.get(k) ?? null,
        setItem: (k: string, v: string) => void store.set(k, v),
        removeItem: (k: string) => void store.delete(k),
      },
    });
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });

  it("換人登入讀不到前一個人的,本人回來還在", () => {
    writeRememberedSig("A", "data:a");
    expect(readRememberedSig("B")).toBeNull();
    clearRememberedSig("B");
    expect(readRememberedSig("A")?.dataUrl).toBe("data:a");
    clearRememberedSig("A");
    expect(readRememberedSig("A")).toBeNull();
  });

  it("舊版沒帶帳號的那一份不讓任何人接手,讀的時候就刪掉", () => {
    store.set("yumin-approval-sig-v1", JSON.stringify({ dataUrl: "data:x", savedAt: Date.now() }));
    expect(readRememberedSig("A")).toBeNull();
    expect(store.size).toBe(0);
  });

  it("超過 60 分鐘失效", () => {
    vi.useFakeTimers();
    writeRememberedSig("A", "data:a");
    vi.advanceTimersByTime(60 * 60 * 1000 + 1);
    expect(readRememberedSig("A")).toBeNull();
  });
});
