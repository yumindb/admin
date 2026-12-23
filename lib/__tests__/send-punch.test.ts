import { beforeEach, describe, expect, it, vi } from "vitest";
import type { PendingClock } from "../offline-clock-queue";

/** 手機端送打卡:先存、再送、送到才刪;沒網路不丟、不收的不無限重送 */
const phone = new Map<string, PendingClock>();
let storageBroken = false;
const clockAction = vi.fn();

vi.mock("../../app/(app)/attendance/actions", () => ({ clockAction: (fd: FormData) => clockAction(fd) }));
vi.mock("../offline-clock-queue", async (original) => ({
  ...(await original<typeof import("../offline-clock-queue")>()),
  enqueue: async (row: PendingClock) => {
    if (storageBroken) throw new Error("no storage");
    phone.set(row.id, row);
  },
  remove: async (id: string) => void phone.delete(id),
  listPending: async () => ({ mine: [...phone.values()], unclaimed: [], others: [] }),
  bumpAttempts: async (id: string, msg: string) => {
    const row = phone.get(id)!;
    phone.set(id, { ...row, attempts: row.attempts + 1, last_error: msg });
  },
}));

const { submitPunch, flushPunches } = await import("../../app/(app)/attendance/send-punch");

const clock = (id: string) => ({
  id,
  event_type: "clock_in" as const,
  case_id: "c1",
  place_id: null,
  site_label: "工地",
  lat: null,
  lng: null,
  accuracy_m: null,
  note: null,
  client_created_at: "2027-01-04T00:00:00.000Z",
});

beforeEach(() => {
  phone.clear();
  storageBroken = false;
  clockAction.mockReset();
  vi.stubGlobal("navigator", { onLine: true });
});

describe("送打卡", () => {
  it("送到 → 手機裡刪掉;帶著同一個編號與按下去的時間", async () => {
    clockAction.mockResolvedValue({ ok: true });
    expect((await submitPunch("u1", clock("k1"))).status).toBe("sent");
    expect(phone.size).toBe(0);
    const fd = clockAction.mock.calls[0][0] as FormData;
    expect(fd.get("client_event_id")).toBe("k1");
    expect(fd.get("pressed_at")).toBe("2027-01-04T00:00:00.000Z");
  });

  it("沒網路、送到一半斷線 → 留在手機裡,回到有網路再送,編號不變", async () => {
    vi.stubGlobal("navigator", { onLine: false });
    expect((await submitPunch("u1", clock("k1"))).status).toBe("queued");
    expect(clockAction).not.toHaveBeenCalled();
    vi.stubGlobal("navigator", { onLine: true });
    clockAction.mockRejectedValueOnce(new Error("Failed to fetch"));
    expect((await submitPunch("u1", clock("k2"))).status).toBe("queued");
    clockAction.mockResolvedValue({ ok: true });
    expect(await flushPunches("u1")).toBe(2);
    expect(phone.size).toBe(0);
    expect((clockAction.mock.calls.at(-1)![0] as FormData).get("client_event_id")).toBe("k2");
  });

  it("沒網路不算失敗次數;伺服器不收的才算,五次之後停", async () => {
    await (vi.stubGlobal("navigator", { onLine: false }), submitPunch("u1", clock("k1")));
    vi.stubGlobal("navigator", { onLine: true });
    clockAction.mockResolvedValue({ ok: false, error: "沒送出去", retry: true });
    await flushPunches("u1");
    expect(phone.get("k1")!.attempts).toBe(0);
    clockAction.mockResolvedValue({ ok: false, error: "超過 7 天" });
    for (let i = 0; i < 7; i++) await flushPunches("u1");
    expect(phone.get("k1")).toMatchObject({ attempts: 5, last_error: "超過 7 天" });
    expect(clockAction).toHaveBeenCalledTimes(6);
  });

  it("同時補送兩次只跑一輪", async () => {
    vi.stubGlobal("navigator", { onLine: false });
    await submitPunch("u1", clock("k1"));
    vi.stubGlobal("navigator", { onLine: true });
    clockAction.mockResolvedValue({ ok: true });
    await Promise.all([flushPunches("u1"), flushPunches("u1")]);
    expect(clockAction).toHaveBeenCalledTimes(1);
  });

  it("換人登入 → 停下來、不動別人的;手機不能存又沒網路 → 老實說沒送到", async () => {
    vi.stubGlobal("navigator", { onLine: false });
    await submitPunch("u1", clock("k1"));
    vi.stubGlobal("navigator", { onLine: true });
    clockAction.mockResolvedValue({ ok: false, error: "換人了", accountMismatch: true });
    await flushPunches("u1");
    expect(phone.get("k1")!.attempts).toBe(0);
    storageBroken = true;
    vi.stubGlobal("navigator", { onLine: false });
    expect((await submitPunch("u1", clock("k9"))).status).toBe("lost");
  });
});
