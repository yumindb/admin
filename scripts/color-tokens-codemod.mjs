#!/usr/bin/env node
/**
 * 把 Tailwind 寫死的色碼 class（例如 `border-[#E0DCD6]`）換成 globals.css 的共用色名
 * （例如 `border-border`）。2026-12-09 配合品牌色改 C3 亮紅銅時寫的。
 *
 * 可以重跑：其他分支（main、模組化、功能首頁）合併前跑一次就會跟著換。
 *
 *   node scripts/color-tokens-codemod.mjs           # 直接改檔
 *   node scripts/color-tokens-codemod.mjs --dry     # 只列出會改什麼
 *   node scripts/color-tokens-codemod.mjs --check   # 有漏網的寫死色碼就 exit 1（給 CI 用）
 *
 * 只動 className 裡的 `xxx-[#hex]`。PDF、LINE 訊息、canvas 這類不能用 CSS 變數的地方
 * 改用 lib/brand-colors.ts，不在這支處理。
 */
import { readFileSync, writeFileSync, readdirSync, statSync } from "node:fs";
import { join, extname } from "node:path";

const ROOTS = ["app", "components", "lib"];
const dry = process.argv.includes("--dry");
const check = process.argv.includes("--check");

// hex（小寫、不含 #）→ token；值可以是字串（不分前綴）或 { 前綴: token, "*": 預設 }
const MAP = {
  // 品牌主色
  "003153": "primary",
  "f5f1ec": { text: "primary-foreground", "*": "background" },
  "5a5050": "foreground",
  "1a1a1a": "foreground",
  "a07850": "accent",
  "8a6d3b": "accent",
  "8b6845": "accent-hover",
  "ffffff": "white",

  // 中性：面
  "faf7f2": "surface",
  "fbf8f4": "surface",
  "fdfcfa": "surface",
  "faf5ef": "surface",
  "f0ebe4": { border: "divider", divide: "divider", "*": "surface-hover" },
  "efeae3": "surface-hover",
  "e8e4de": { text: "secondary", border: "border", "*": "secondary" },
  "f3f4f6": "muted",

  // 中性：線
  "e0dcd6": "border",
  "e5e7eb": "border",
  "e8e2da": "divider",
  "efebe6": "divider",
  "f2efeb": "divider",
  "eae5de": "divider",
  "d6d0c7": "border-strong",
  "d4cfc8": "border-strong",

  // 中性：字
  "8a847c": "muted-foreground",
  "8a8580": "muted-foreground",
  "9b9590": "muted-foreground",
  "9c9088": "muted-foreground",
  "a39c92": "muted-foreground",
  "6b7280": "muted-foreground",
  "c9c3bb": { text: "faint", "*": "border-strong" },
  "c9c3ba": { text: "faint", "*": "border-strong" },
  "c8c2ba": { text: "faint", "*": "border-strong" },
  "b8b0a6": { text: "faint", "*": "border-strong" },
  "b5afa7": { text: "faint", "*": "border-strong" },

  // 紅銅（淺底上的重點標籤）
  "faf3e8": "copper-soft",
  "c9b79c": "copper-line",
  "c9b59a": "copper-line",
  "e6d9ca": "copper-line",
  "e8dfd3": "copper-line",

  // 資訊（深藍系）
  "eef2f6": "info-soft",
  "eef3f7": "info-soft",
  "f0f4f8": "info-soft",
  "b8c4d0": "info-line",
  "3a5670": "info",
  "0369a1": "info",
  "3a6ea5": "info",
  "2c577e": "info",
  "4f7391": "info",

  // 成功
  "4a7c59": "success",
  "15803d": "success-strong",
  "3a6347": "success-strong",
  "4d7c0f": "success-strong",
  "ecfdf5": "success-soft",
  "f3f8f4": "success-soft",
  "a7f3d0": "success-line",
  "a7d7b1": "success-line",
  "cfe3d6": "success-line",

  // 提醒／待處理
  "d97706": "warning",
  "f59e0b": "warning",
  "92400e": "warning-strong",
  "78350f": "warning-strong",
  "b45309": "warning-strong",
  "c2410c": "warning-strong",
  "fffbeb": "warning-soft",
  "fef3c7": "warning-soft",
  "fff7e0": "warning-soft",
  "fff7ed": "warning-soft",
  "fde68a": "warning-line",
  "fcd34d": "warning-line",
  "fdba74": "warning-line",
  "d9a441": "warning-line",

  // 錯誤／退件
  "b91c1c": "destructive",
  "dc2626": "destructive",
  "991b1b": "danger-strong",
  "7f1d1d": "danger-strong",
  "fef2f2": "danger-soft",
  "fee2e2": "danger-soft",
  "fce7e7": "danger-soft",
  "fca5a5": "danger-line",
  "fecaca": "danger-line",
};

const PREFIXES =
  "bg|text|border(?:-[trblxy])?|divide|ring|ring-offset|outline|fill|stroke|from|via|to|accent|caret|decoration|placeholder|shadow";
const RE = new RegExp(`\\b(${PREFIXES})-\\[#([0-9a-fA-F]{6}|[0-9a-fA-F]{3})\\]`, "g");

// Tailwind 內建色票（text-red-700、bg-amber-50…）也算寫死：換成狀態色名。
// 灰階（slate/gray…）沒有自動對應，會列在「保留原樣」讓人手動決定。
const NATIVE_FAMILY = {
  red: "danger", rose: "danger",
  amber: "warning", yellow: "warning", orange: "warning",
  emerald: "success", green: "success", lime: "success", teal: "success",
  blue: "info", sky: "info", indigo: "info", cyan: "info",
};
const NATIVE_RE = new RegExp(
  `\\b(${PREFIXES})-(slate|gray|zinc|neutral|stone|red|rose|orange|amber|yellow|lime|green|emerald|teal|cyan|sky|blue|indigo|violet|purple|fuchsia|pink)-(50|[1-9]00|950)\\b`,
  "g",
);
function resolveNative(family, shade) {
  const kind = NATIVE_FAMILY[family];
  if (!kind) return null;
  const n = Number(shade);
  if (n <= 100) return `${kind}-soft`;
  if (n <= 300) return `${kind}-line`;
  if (n <= 600) return kind === "danger" ? "destructive" : kind;
  if (kind === "danger") return n <= 700 ? "destructive" : "danger-strong";
  return kind === "info" ? "info" : `${kind}-strong`;
}

function resolve(prefix, hex) {
  const entry = MAP[hex.toLowerCase()];
  if (!entry) return null;
  if (typeof entry === "string") return entry;
  const base = prefix.startsWith("border") ? "border" : prefix;
  return entry[base] ?? entry["*"] ?? null;
}

function walk(dir, out = []) {
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) walk(p, out);
    else if ([".ts", ".tsx"].includes(extname(p))) out.push(p);
  }
  return out;
}

let changedFiles = 0;
let replaced = 0;
const leftovers = new Map();

for (const file of ROOTS.flatMap((r) => walk(r))) {
  const src = readFileSync(file, "utf8");
  let n = 0;
  const next = src.replace(RE, (m, prefix, hex) => {
    const token = resolve(prefix, hex);
    if (!token) {
      leftovers.set(`${file}: ${m}`, true);
      return m;
    }
    n++;
    return `${prefix}-${token}`;
  }).replace(NATIVE_RE, (m, prefix, family, shade) => {
    const token = resolveNative(family, shade);
    if (!token) {
      leftovers.set(`${file}: ${m}`, true);
      return m;
    }
    n++;
    return `${prefix}-${token}`;
  });
  if (n > 0) {
    changedFiles++;
    replaced += n;
    if (dry || check) console.log(`${file}: ${n}`);
    else writeFileSync(file, next);
  }
}

console.log(`\n${dry || check ? "會換" : "已換"} ${replaced} 處，${changedFiles} 個檔案`);
if (leftovers.size) {
  console.log(`\n沒有對應色名、保留原樣的 ${leftovers.size} 處：`);
  for (const k of leftovers.keys()) console.log("  " + k);
}
if (check && replaced + leftovers.size > 0) process.exit(1);
