import type { NextConfig } from "next";
import path from "node:path";

// 用 __dirname 組出絕對路徑再 require,不寫 `import ... from "./lib/env-guard"`:
// Next 轉譯 next.config.ts 時會把相對路徑改成相對於「啟動時所在的資料夾」,
// 從別的資料夾啟動(例如預覽面板用 `next dev <專案路徑>`)就找不到檔案(2026-12-07 踩到)。
// eslint-disable-next-line @typescript-eslint/no-require-imports
const { assertDeployEnv } = require(path.join(__dirname, "lib", "env-guard.ts")) as typeof import("./lib/env-guard");

// 在 Vercel 上建置時,確認這個環境連的是對的資料庫(Production ↔ 正式站、Preview ↔ 測試站);
// 勾錯環境變數的版本會在這裡建置失敗,上不了線。本機與 CI 不檢查。見 lib/env-guard.ts。
assertDeployEnv(process.env);

/**
 * 全站安全標頭(2026-09-26 資安健檢):
 * - X-Frame-Options:不讓別的網站把簽核頁嵌進 iframe 騙人點(clickjacking)
 * - X-Content-Type-Options:瀏覽器不要猜檔案類型
 * - Referrer-Policy:連到外站時只帶網域,不帶完整網址(網址裡可能有案件 / 日誌 id)
 * - Permissions-Policy:只有本站能用定位(打卡)與相機,其他功能一律關
 * - X-Robots-Tag:內部系統,不要被搜尋引擎收錄
 */
const SECURITY_HEADERS = [
  { key: "X-Frame-Options", value: "DENY" },
  { key: "X-Content-Type-Options", value: "nosniff" },
  { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
  {
    key: "Permissions-Policy",
    value: "geolocation=(self), camera=(self), microphone=(), payment=(), usb=()",
  },
  { key: "X-Robots-Tag", value: "noindex, nofollow" },
];

const nextConfig: NextConfig = {
  poweredByHeader: false,
  experimental: {
    serverActions: {
      // 簽名 PNG dataURL + 多張照片 base64 併送會踩 Next 預設 1MB 上限。
      // 4MB 給簽核 + 6 張壓過的照片留充裕空間。
      bodySizeLimit: "4mb",
    },
  },
  // 2026-12-21 後台分頁搬到導覽列、人員權限改成帳號管理;舊網址(書籤、網站動態的舊紀錄)照樣到得了
  async redirects() {
    return [
      { source: "/admin", destination: "/accounts", permanent: false },
      { source: "/admin/people/:id", destination: "/accounts/:id", permanent: false },
    ];
  },
  async headers() {
    return [
      { source: "/:path*", headers: SECURITY_HEADERS },
      // 財務系統第 1 步:Phil 的畫面放在 /finance 頁面裡的 iframe(同一個網站)。
      // 只有這一段路徑放寬成「本站的頁面可以嵌」,別的網站一樣嵌不了;其他路徑維持 DENY。
      // 同一個標頭後面的規則會蓋掉前面的,所以要排在全站規則之後。
      {
        source: "/api/finance/app/:path*",
        headers: [{ key: "X-Frame-Options", value: "SAMEORIGIN" }],
      },
      // 投標估價第 1 步:同上,Phil 的畫面放在 /bid 頁面裡的 iframe
      {
        source: "/api/bid/app/:path*",
        headers: [{ key: "X-Frame-Options", value: "SAMEORIGIN" }],
      },
    ];
  },
};

export default nextConfig;
