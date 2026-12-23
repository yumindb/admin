import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { createServerClient } from "@supabase/ssr";
import { describe, expect, it } from "vitest";
import { buildHomeTiles } from "../home-tiles";
import { buildModuleCards } from "../module-cards";
import { ALL_MODULES_PATH, ALL_PAGES, pageOpensFor, usesTileHome } from "../modules";
import { buildNav } from "../nav";
import { effectivePerms } from "../perms/effective";
import type { UserRole } from "../types";

/**
 * 對**正在跑的本機開發站**(連測試站資料庫)用九個假帳號實際登入檢查(平常跳過,要跑才跑):
 *
 *   LIVE_CHECK_URL=http://127.0.0.1:3111 LIVE_SYSADMINS=officee \
 *     npx vitest run lib/__tests__/live-access.test.ts
 *
 * 檢查四件事,都是「功能清單 / 權限說的」對「畫面實際出來的」:
 *   1. 每個帳號的導覽列(桌機 + 手機)= buildNav 用角色預設算出來的(紅色數字不比)
 *   2. 清單裡每一個固定網址:進得去 / 進不去 = pageOpensFor
 *   3. 薪資金額只有核定人與被勾選的助理看得到;系統監控只有名單上的人進得去
 *   4. 「全部功能」頁:卡片(哪些可以用、哪些上鎖、各連到哪)= buildModuleCards 算出來的,
 *      而且卡片上每一個連結實際點得進去。現場人員與工地主任的這一頁是大圖示首頁(2026-12-23):
 *      比大圖示＋下方小清單(buildHomeTiles),沒有上鎖的
 *
 * LIVE_SYSADMINS = 那台開發站的 SYSTEM_ADMIN_USERNAMES 裡,有哪些是這九個假帳號(逗號分隔)。
 * 讀 .env.development.local 的測試站網址與假帳號共用密碼;網址不是測試站就整個不跑。只讀不寫。
 */
const TEST_REF = "kpvszdxejuhtvmuifhdd";

function loadEnv(): Record<string, string> {
  const file = join(__dirname, "..", "..", ".env.development.local");
  if (!existsSync(file)) return {};
  const out: Record<string, string> = {};
  for (const line of readFileSync(file, "utf8").split(/\r?\n/)) {
    const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/);
    if (m) out[m[1]] = m[2].replace(/^["']|["']$/g, "");
  }
  return out;
}

const base = (process.env.LIVE_CHECK_URL ?? "").replace(/\/$/, "");
const env = base ? loadEnv() : {};
const supabaseUrl = env.NEXT_PUBLIC_SUPABASE_URL ?? "";
const enabled = !!base && supabaseUrl.includes(TEST_REF) && !!env.TEST_ACCOUNT_PASSWORD;
const sysadmins = new Set(
  (process.env.LIVE_SYSADMINS ?? "").split(",").map((s) => s.trim()).filter(Boolean),
);

const ACCOUNTS: { username: string; role: UserRole; payroll: boolean }[] = [
  { username: "boss", role: "owner", payroll: true },
  { username: "acct", role: "office_staff", payroll: true },
  { username: "officed", role: "office_staff", payroll: false },
  { username: "officee", role: "office_staff", payroll: false },
  { username: "officef", role: "office_staff", payroll: false },
  { username: "reviewer", role: "reviewer", payroll: false },
  { username: "supa", role: "site_supervisor", payroll: false },
  { username: "supb", role: "site_supervisor", payroll: false },
  { username: "fieldc", role: "field_assistant", payroll: false },
];

const NO_PAYROLL_HINT = "勾成「可處理薪資」才看得到";

async function cookieFor(username: string): Promise<string> {
  const jar = new Map<string, string>();
  const client = createServerClient(supabaseUrl, env.NEXT_PUBLIC_SUPABASE_ANON_KEY, {
    cookies: {
      getAll: () => [...jar].map(([name, value]) => ({ name, value })),
      setAll: (list) =>
        list.forEach(({ name, value }) => (value ? jar.set(name, value) : jar.delete(name))),
    },
  });
  const { error } = await client.auth.signInWithPassword({
    email: `${username}@yumin.local`,
    password: env.TEST_ACCOUNT_PASSWORD,
  });
  if (error) throw new Error(`${username} 登入失敗:${error.message}`);
  return [...jar].map(([k, v]) => `${k}=${v}`).join("; ");
}

type Outcome = "open" | "not-found" | `redirect:${string}` | `status:${number}`;

async function visit(cookie: string, path: string): Promise<{ outcome: Outcome; html: string }> {
  const res = await fetch(base + path, { headers: { cookie }, redirect: "manual" });
  const html = await res.text();
  if (res.status >= 300 && res.status < 400) {
    return { outcome: `redirect:${res.headers.get("location") ?? "?"}`, html };
  }
  if (res.status !== 200) return { outcome: `status:${res.status}`, html };
  // 版面先送出去之後才知道結果的頁面:狀態碼是 200,結果寫在內容裡
  if (html.includes('data-dgst="NEXT_HTTP_ERROR_FALLBACK;404"')) return { outcome: "not-found", html };
  const redirect = html.match(/NEXT_REDIRECT;[a-z]+;([^;"\\]+)/);
  if (redirect) return { outcome: `redirect:${redirect[1]}`, html };
  return { outcome: "open", html };
}

/** 從頁面附帶的資料裡找出交給導覽列元件的那個陣列(zones = 桌機的分區、tabs = 手機) */
function navProp(html: string, prop: "zones" | "tabs"): unknown[] {
  const chunks = [...html.matchAll(/self\.__next_f\.push\(\[1,("(?:[^"\\]|\\.)*")\]\)/g)].map(
    (m) => JSON.parse(m[1]) as string,
  );
  const flight = chunks.join("");
  const start = flight.indexOf(`"${prop}":[`);
  if (start < 0) return [];
  let i = start + prop.length + 3;
  let depth = 0;
  let inString = false;
  for (; i < flight.length; i++) {
    const ch = flight[i];
    if (inString) {
      if (ch === "\\") i++;
      else if (ch === '"') inString = false;
    } else if (ch === '"') inString = true;
    else if (ch === "[") depth++;
    else if (ch === "]") {
      depth--;
      if (depth === 0) break;
    }
  }
  return JSON.parse(flight.slice(start + prop.length + 3, i + 1)) as unknown[];
}

type RenderedCard = { key: string; locked: boolean; hrefs: string[] };

/**
 * 「全部功能」頁畫出來的卡片(每張卡片有 data-module / data-state)。
 * 頁面內容是版面送出去之後才補上的(不在 <main> 的原始位置),所以整份 HTML 都找;
 * 一張卡片的範圍 = 到下一張卡片為止,最後一張到它那一區的 </section>。
 */
/**
 * 伺服器把長頁面分段送:先留 <template id="P:1">,內容之後才在 <div hidden id="S:1"> 送到,瀏覽器再搬回去。
 * 分幾段每次不一定,不接回去的話卡片和它的連結會散在不同段。這裡照瀏覽器的做法接好再比。
 */
function stitch(html: string): string {
  const parts = new Map<string, string>();
  let out = html.replace(
    /<div hidden id="S:([0-9a-f]+)">([\s\S]*?)<\/div>(?=<div hidden id="S:|<script[^>]*>\$R)/g,
    (_, id: string, body: string) => {
      parts.set(id, body);
      return "";
    },
  );
  for (let i = 0; i <= parts.size; i++) {
    const next = out.replace(/<template id="[PB]:([0-9a-f]+)"><\/template>/g, (m, id: string) => parts.get(id) ?? m);
    if (next === out) break;
    out = next;
  }
  return out;
}

function renderedCards(raw: string, tileHome = false): RenderedCard[] {
  const html = stitch(raw);
  const marks = [...html.matchAll(/data-module="([^"]+)" data-state="(open|locked)"/g)];
  if (tileHome) {
    // 大圖示的 data-module 就寫在 <a> 上;小清單寫在外面那一格 → 這一格附近的第一個連結就是它的
    return marks.map((m) => {
      const tagStart = html.lastIndexOf("<", m.index);
      const from = html.startsWith("<a ", tagStart) ? tagStart : m.index;
      const link = html.slice(from).match(/<a [^>]*href="([^"]+)"/);
      return { key: m[1], locked: m[2] === "locked", hrefs: link ? [link[1]] : [] };
    });
  }
  return marks.map((m, i) => {
    const end = i + 1 < marks.length ? marks[i + 1].index : html.indexOf("</section>", m.index);
    const segment = html.slice(m.index, end);
    return {
      key: m[1],
      locked: m[2] === "locked",
      hrefs: [...segment.matchAll(/<a [^>]*href="([^"]+)"/g)].map((a) => a[1]),
    };
  });
}

/** 紅色待辦數字不比(看當下測試站有幾筆待辦);分區裡的頁、手機的格子都拿掉 badge */
const withoutBadge = (list: unknown[]): unknown[] =>
  list.map((item) => {
    const rest = { ...(item as Record<string, unknown>) };
    delete rest.badge;
    if (Array.isArray(rest.pages)) rest.pages = withoutBadge(rest.pages);
    return rest;
  });

describe.skipIf(!enabled)("本機開發站:九個假帳號實際登入", () => {
  for (const account of ACCOUNTS) {
    const systemAdmin = sysadmins.has(account.username);

    it(`${account.username}(${account.role}${systemAdmin ? " + 系統管理者" : ""})`, async () => {
      const cookie = await cookieFor(account.username);
      const problems: string[] = [];

      // 1. 導覽列 — 從 /account 這頁看(每個角色都進得去)
      const home = await visit(cookie, "/account");
      expect(home.outcome).toBe("open");
      const expected = buildNav({
        role: account.role,
        perms: effectivePerms({
          role: account.role,
          systemAdmin,
          overrides:
            account.payroll && account.role !== "owner"
              ? [{ perm_key: "payroll.money", effect: "grant" }]
              : [],
        }),
        approvalsBadge: 0,
        leavesBadge: 0,
        proxyActive: false,
      });
      expect(withoutBadge(navProp(home.html, "zones"))).toEqual(withoutBadge(expected.zones));
      expect(withoutBadge(navProp(home.html, "tabs"))).toEqual(withoutBadge(expected.mobileTabs));

      // 2. 清單裡每一個固定網址
      for (const page of ALL_PAGES) {
        if (page.dynamic) continue;
        const want = pageOpensFor(page, account.role, systemAdmin);
        const { outcome } = await visit(cookie, page.path);
        // 入口頁自己轉到底下的子頁(/system → /system/usage)也算進得去
        const opened = outcome === "open" || outcome.startsWith(`redirect:${page.path}/`);
        if (opened !== want) {
          problems.push(`${page.path}: 清單說${want ? "進得去" : "進不去"},實際 ${outcome}`);
        }
      }

      // 3. 薪資金額
      for (const path of ["/payroll/items", "/payroll/close", "/payroll/slips"]) {
        const { outcome, html } = await visit(cookie, path);
        if (outcome !== "open") continue; // 進不去的角色上面已經比過
        const blocked = html.includes(NO_PAYROLL_HINT);
        if (blocked === account.payroll) {
          problems.push(`${path}: 應該${account.payroll ? "看得到" : "看不到"}金額`);
        }
      }

      // 系統監控
      const system = await visit(cookie, "/system/timeline");
      if ((system.outcome === "open") !== systemAdmin) {
        problems.push(`/system/timeline: 實際 ${system.outcome}`);
      }

      // 4. 全部功能頁
      const all = await visit(cookie, ALL_MODULES_PATH);
      expect(all.outcome).toBe("open");
      const cards = buildModuleCards({
        role: account.role,
        perms: effectivePerms({
          role: account.role,
          systemAdmin,
          overrides:
            account.payroll && account.role !== "owner"
              ? [{ perm_key: "payroll.money", effect: "grant" }]
              : [],
        }),
        systemAdmin,
        proxyActive: false,
      });
      const tileHome = usesTileHome(account.role);
      const homeTiles = buildHomeTiles(account.role, cards);
      const expectedCards: RenderedCard[] = tileHome
        ? [
            ...homeTiles.tiles.map((c) => ({
              key: c.key,
              locked: false,
              hrefs: [c.key === "field-reports" ? "/field-reports/new" : c.href!],
            })),
            ...homeTiles.more.map((c) => ({ key: c.key, locked: false, hrefs: [c.href!] })),
          ]
        : [...cards.groups.flatMap((g) => g.cards), ...cards.locked].map((c) => ({
            key: c.key,
            locked: c.locked,
            hrefs: c.href ? [c.href, ...c.links.map((l) => l.href)] : [],
          }));
      const rendered = renderedCards(all.html, tileHome);
      expect(rendered).toEqual(expectedCards);
      for (const href of rendered.flatMap((c) => c.hrefs)) {
        const { outcome } = await visit(cookie, href);
        if (outcome !== "open" && !outcome.startsWith(`redirect:${href}/`)) {
          problems.push(`全部功能的卡片連到 ${href},實際 ${outcome}`);
        }
      }

      expect(problems).toEqual([]);
    }, 600_000);
  }
});
