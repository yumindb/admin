#!/usr/bin/env node
/**
 * 用品牌徽章重產 App 圖示（瀏覽器分頁、手機主畫面、PWA）：深藍底＋紅銅徽章，
 * 跟品牌書的反白版 Logo 一致。改品牌色或換徽章檔後跑一次：
 *
 *   node scripts/make-app-icons.mjs
 *
 * 來源：public/yumin-badge.svg（從 D:\Evelyn\yumin\Logo\yumin-badge-svg.svg 複製）、
 * 底色取 lib/brand-colors.ts 的 navy。
 */
import { readFileSync, writeFileSync } from "node:fs";
import sharp from "sharp";

const NAVY = readFileSync("lib/brand-colors.ts", "utf8").match(/navy:\s*"(#[0-9A-Fa-f]{6})"/)[1];
const badge = readFileSync("public/yumin-badge.svg");

// 徽章高度佔圖示的比例：沿用舊圖示的版面（小圖放大一點才看得清楚）
const ratioFor = (size) => (size <= 48 ? 0.66 : size === 180 ? 0.6 : 0.56);

async function icon(size) {
  const h = Math.round(size * ratioFor(size));
  const mark = await sharp(badge, { density: 600 }).resize({ height: h }).png().toBuffer();
  const { width: w } = await sharp(mark).metadata();
  return sharp({ create: { width: size, height: size, channels: 4, background: NAVY } })
    .composite([{ input: mark, left: Math.round((size - w) / 2), top: Math.round((size - h) / 2) }])
    .png()
    .toBuffer();
}

for (const [file, size] of [
  ["public/icon-32.png", 32],
  ["public/icon-192.png", 192],
  ["public/icon-512.png", 512],
  ["public/apple-touch-icon.png", 180],
]) {
  writeFileSync(file, await icon(size));
  console.log(file, size);
}

// favicon.ico：16／32／48／256 四張 PNG 包成一個 ICO
const sizes = [16, 32, 48, 256];
const pngs = await Promise.all(sizes.map(icon));
const header = Buffer.alloc(6 + 16 * sizes.length);
header.writeUInt16LE(0, 0);
header.writeUInt16LE(1, 2);
header.writeUInt16LE(sizes.length, 4);
let offset = header.length;
sizes.forEach((s, i) => {
  const o = 6 + i * 16;
  header[o] = s >= 256 ? 0 : s;
  header[o + 1] = s >= 256 ? 0 : s;
  header.writeUInt16LE(1, o + 4);
  header.writeUInt16LE(32, o + 6);
  header.writeUInt32LE(pngs[i].length, o + 8);
  header.writeUInt32LE(offset, o + 12);
  offset += pngs[i].length;
});
writeFileSync("app/favicon.ico", Buffer.concat([header, ...pngs]));
console.log("app/favicon.ico", sizes.join("/"));
