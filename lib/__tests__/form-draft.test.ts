import { describe, expect, it } from "vitest";
import { accountDraftKey, readAccountDraft } from "@/lib/form-draft";

function fakeStorage(init: Record<string, string> = {}) {
  const m = new Map(Object.entries(init));
  return {
    getItem: (k: string) => m.get(k) ?? null,
    setItem: (k: string, v: string) => void m.set(k, v),
    removeItem: (k: string) => void m.delete(k),
    keys: () => [...m.keys()],
  };
}

const BASE = "yumin-newlog-draft-v3";

describe("表單草稿分帳號", () => {
  it("A 的草稿 B 讀不到,A 自己讀得到", () => {
    const s = fakeStorage({ [accountDraftKey(BASE, "a")]: "A 寫的" });
    expect(readAccountDraft(s, BASE, "b")).toBeNull();
    expect(readAccountDraft(s, BASE, "a")).toBe("A 寫的");
  });

  it("舊版沒帶帳號的草稿只被接手一次", () => {
    const s = fakeStorage({ [BASE]: "舊草稿" });
    expect(readAccountDraft(s, BASE, "a")).toBe("舊草稿");
    expect(s.keys()).toEqual([accountDraftKey(BASE, "a")]);
    expect(readAccountDraft(s, BASE, "b")).toBeNull();
    expect(readAccountDraft(s, BASE, "a")).toBe("舊草稿");
  });

  it("自己已經有草稿時不會被舊草稿蓋掉", () => {
    const s = fakeStorage({ [BASE]: "舊", [accountDraftKey(BASE, "a")]: "新" });
    expect(readAccountDraft(s, BASE, "a")).toBe("新");
  });

  it("空間不足搬不過去時,照樣還原而且舊草稿還在", () => {
    const s = fakeStorage({ [BASE]: "舊" });
    s.setItem = () => {
      throw new Error("quota");
    };
    expect(readAccountDraft(s, BASE, "a")).toBe("舊");
    expect(s.getItem(BASE)).toBe("舊");
  });
});
