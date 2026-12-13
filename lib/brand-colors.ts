/**
 * 品牌色的 hex 值，給「用不到 CSS 變數」的地方：PDF、LINE 訊息、canvas 簽名筆色、
 * QR code、地圖圖釘、inline style 等。頁面的 className 一律用 app/globals.css 的色名。
 *
 * 2026-12-09 品牌定版「C3 亮紅銅」。改色時這裡和 globals.css 要一起改。
 */
export const BRAND = {
  navy: "#002B4E", // 深海軍藍（主色）
  ink: "#26313D", // 藍黑（內文）
  muted: "#5A6675", // 次要文字
  ivory: "#F8F7F5", // 淺米白（底色）
  surface: "#FAF9F7", // 卡片裡的淺底區塊
  border: "#DCE1E7",
  deepCopper: "#8B532F", // 深銅：淺底上的紅銅字
  copper: "#CE8456", // 亮紅銅：可以當線條與邊框，淺底上不當字（淺底上的線條、圖示、符號用它，深銅只給字）
  slate: "#4F6478", // 藍灰（深藍的淺一階，圖表次要色）
  info: "#2E5578",
  success: "#4A7C59",
  warning: "#9A6514",
  danger: "#B91C1C",
} as const;
