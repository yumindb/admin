#!/usr/bin/env node
/**
 * 投標估價的假資料:一份材料價格表、一份業主標單、兩家廠商的報價。都是編的,給測試站試用。見 docs/BID.md。
 *
 *   node scripts/bid-mock-data.mjs --from "<交接包資料夾>" --out "<輸出資料夾>"
 *
 * 價格表的欄位名稱含經銷商名稱,那份名單只在交接包裡(這個 repo 是公開的,不寫進來),所以用讀的。
 * 輸出的 xlsx 也因此**不要放進 repo**。
 */
import fs from "node:fs";
import path from "node:path";
import XLSX from "xlsx";

function arg(name) {
  const i = process.argv.indexOf(name);
  return i >= 0 ? process.argv[i + 1] : undefined;
}
const from = arg("--from");
const out = arg("--out");
if (!from || !out) {
  console.error("✗ 要用 --from 指出交接包、--out 指出輸出資料夾");
  process.exit(1);
}
const core = fs.readFileSync(path.join(from, "02_原始碼", "src", "core.js"), "utf8");
const list = core.match(/const VENDORS=\[([^\]]*)\]/)?.[1];
const vendors = list ? [...list.matchAll(/"([^"]+)"/g)].map((m) => m[1]) : [];
if (vendors.length < 2) {
  console.error("✗ 讀不到交接包裡的經銷商名單(core.js 的 VENDORS)");
  process.exit(1);
}

fs.mkdirSync(out, { recursive: true });
function save(name, sheets) {
  const wb = XLSX.utils.book_new();
  for (const [title, rows] of sheets) XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet(rows), title);
  fs.writeFileSync(path.join(out, name), XLSX.write(wb, { type: "buffer", bookType: "xlsx" }));
  console.log(`  ${name}`);
}

/* ---------- 材料價格表 ---------- */
const groups = [
  ["假-管", "假牌甲", "PVC管", 0.62],
  ["假-線", "假牌乙", "PVC電線", 0.71],
  ["假-開", "假牌丙", "無熔線開關", 0.55],
];
const groupRows = [
  ["群組代碼", "廠牌", "品項", "目前折數", "生效日期", ...vendors.flatMap((v) => [`${v}折數`, `${v}日期`])],
  ...groups.map(([code, brand, item, d]) => [
    code, brand, item, d, "115.12",
    ...vendors.flatMap((_, i) => [Math.round((d + (i - 1) * 0.02) * 100) / 100, "115.11"]),
  ]),
];
const items = [];
for (const [mm, price] of [[16, 12], [20, 16], [28, 24], [35, 33], [41, 41], [52, 55]]) {
  items.push(["管材", "PVC管", "假牌甲", `${mm}mm`, "M", price, "假-管"]);
}
for (const [spec, price] of [["2.0mm", 14], ["5.5mm2", 33], ["8mm2", 47], ["14mm2", 80], ["22mm2", 122]]) {
  items.push(["電線電纜", "PVC電線", "假牌乙", spec, "M", price, "假-線"]);
}
for (const [spec, price] of [["1P 20A", 260], ["2P 30A", 620], ["3P 50A", 1450], ["3P 100A", 2600]]) {
  items.push(["開關", "無熔線開關", "假牌丙", spec, "只", price, "假-開"]);
}
save("材料價格查詢系統.xlsx", [
  ["材料總表", [
    ["編號", "大類", "品項", "廠牌", "規格", "單位", "牌價", "折數群組", "計價方式", "備註"],
    ...items.map((r, i) => [`T${String(i + 1).padStart(3, "0")}`, ...r, "牌價×折數", "假資料"]),
  ]],
  ["折數表", groupRows],
]);

/* ---------- 業主標單 ---------- */
const H = ["項次", "項目及說明", "單位", "數量", "單價", "複價", "備註"];
const boq = [
  ["假資料 示範倉庫新建工程（測試用，不是真的案子）"],
  [],
  H,
  ["壹", "機電工程"],
  ["一", "配管配線工程"],
  ["1", "PVC管 20mm", "M", 850],
  ["2", "PVC管 28mm", "M", 420],
  ["3", "PVC管 52mm", "M", 160],
  ["4", "PVC電線 2.0mm", "M", 3200],
  ["5", "PVC電線 5.5mm2", "M", 1800],
  ["6", "PVC電線 22mm2", "M", 260],
  ["", "小計"],
  ["二", "配電盤工程"],
  ["1", "總開關箱 MP（含箱體、銅排）", "面", 1],
  ["2", "照明分電盤 LP-1", "面", 3],
  ["3", "無熔線開關 3P 100A", "只", 2],
  ["4", "無熔線開關 2P 30A", "只", 18],
  ["", "小計"],
  ["三", "燈具工程"],
  ["1", "LED 天井燈 150W", "盞", 48],
  ["2", "緊急照明燈", "盞", 16],
  ["", "小計"],
  ["四", "其他"],
  ["1", "測試及送審資料", "式", 1],
  ["2", "工程管理費", "式", 1],
  ["", "小計"],
  ["", "合計"],
];
save("示範標單_倉庫新建.xlsx", [["詳細表", boq]]);

/* ---------- 廠商報價 ---------- */
const Q = ["品名", "單位", "數量", "單價", "複價"];
for (const [vendor, mp, lp] of [["示範盤商甲", 86000, 21500], ["示範盤商乙", 81000, 23800]]) {
  save(`${vendor}_配電盤報價.xlsx`, [["報價單", [
    [`${vendor}（假資料）報價單`],
    Q,
    ["總開關箱 MP（含箱體、銅排）", "面", 1, mp, mp],
    ["照明分電盤 LP-1", "面", 3, lp, lp * 3],
  ]]]);
}
save("示範燈具行_燈具報價.xlsx", [["報價單", [
  ["示範燈具行（假資料）報價單"],
  Q,
  ["LED 天井燈 150W", "盞", 48, 1850, 1850 * 48],
  ["緊急照明燈", "盞", 16, 620, 620 * 16],
]]]);
console.log(`✓ 已輸出到 ${out}(假資料,不要放進 repo)`);
