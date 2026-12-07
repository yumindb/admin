import { z } from "zod";
import { tryGetActor } from "@/lib/auth/require-role";
import { createServiceClient } from "@/lib/supabase/server";
import { insertBlockedMessages, monitorWriteEnabled } from "@/lib/monitor/server";
import { MONITOR_HEADERS } from "@/lib/monitor/shared";
import {
  BLOCK_BATCH_MAX,
  BLOCK_MESSAGE_MAX,
  BLOCK_RATE_MAX,
  BLOCK_RATE_WINDOW_MS,
  remainingQuota,
} from "@/lib/monitor/blocked";

/**
 * 使用者「被擋住」時看到的訊息(lib/monitor/blocked-client.ts 用 sendBeacon 送來)→ blocked_messages。
 *
 * - 只收已登入的人(proxy 也會把未登入的請求導走)
 * - 一次最多 10 則、每則訊息最多 500 字;每人 10 分鐘最多 60 則,超過的直接丟掉
 * - 資料表還沒建(migration-2.47 沒跑)→ 靜默略過
 * - 一律回 204:瀏覽器端不需要知道結果,也不會因為這裡出錯而有任何畫面反應
 */

const EventSchema = z.object({
  kind: z.enum(["toast", "action"]),
  level: z.enum(["error", "warning"]).default("error"),
  message: z.string().trim().min(1).max(BLOCK_MESSAGE_MAX),
  shown: z.boolean().default(true),
  path: z.string().max(300).nullish(),
  actionId: z
    .string()
    .regex(/^[0-9a-f]{8,100}$/i)
    .nullish(),
  requestId: z.string().uuid().nullish(),
  // 「幾毫秒前發生的」— 用伺服器時間往回推,不直接信任瀏覽器的時鐘
  ageMs: z.number().min(0).max(10 * 60_000).default(0),
});

const BodySchema = z.object({ events: z.array(EventSchema).min(1).max(BLOCK_BATCH_MAX) });

const MAX_BODY_BYTES = 16 * 1024;

const noContent = () => new Response(null, { status: 204 });

export async function POST(request: Request) {
  try {
    if (!monitorWriteEnabled()) return noContent();
    const actor = await tryGetActor();
    if (!actor) return noContent();

    const text = await request.text();
    if (text.length > MAX_BODY_BYTES) return noContent();
    let json: unknown;
    try {
      json = JSON.parse(text);
    } catch {
      return noContent();
    }
    const parsed = BodySchema.safeParse(json);
    if (!parsed.success) return noContent();

    // 「現在」用 proxy 收到請求的時間(x-ym-t0),不是這裡開始處理的時間 —
    // 冷啟動 / 本機第一次編譯會晚好幾秒,用處理時間往回推會把訊息排到後面的步驟之後。
    const received = Number(request.headers.get(MONITOR_HEADERS.start));
    const handledAt = Date.now();
    const now =
      Number.isFinite(received) && received > 0 && received <= handledAt && handledAt - received < 10 * 60_000
        ? received
        : handledAt;
    const { count, error } = await createServiceClient()
      .from("blocked_messages")
      .select("id", { count: "exact", head: true })
      .eq("user_id", actor.id)
      .gte("occurred_at", new Date(now - BLOCK_RATE_WINDOW_MS).toISOString());
    if (error) return noContent(); // 表還沒建 / 暫時查不到 — 不記
    const quota = remainingQuota(count ?? 0, parsed.data.events.length, BLOCK_RATE_MAX);
    if (quota <= 0) return noContent();

    await insertBlockedMessages(
      parsed.data.events.slice(0, quota).map((e) => ({
        kind: e.kind,
        level: e.level,
        message: e.message,
        shown: e.shown,
        path: e.path ?? null,
        actionId: e.actionId ?? null,
        requestId: e.requestId ?? null,
        occurredAt: new Date(now - e.ageMs),
      })),
      { userId: actor.id, role: actor.role, userAgent: request.headers.get("user-agent") },
    );
  } catch {
    // 回報端點本身出錯也不回錯誤給瀏覽器
  }
  return noContent();
}
