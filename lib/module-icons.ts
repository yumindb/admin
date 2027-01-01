import {
  Award,
  Bell,
  Calculator,
  CalendarDays,
  CalendarHeart,
  CalendarOff,
  Camera,
  ChartColumn,
  ClipboardCheck,
  DoorOpen,
  UserPlus,
  FileText,
  FolderKanban,
  Gauge,
  HandCoins,
  HardHat,
  IdCard,
  KeyRound,
  Landmark,
  LayoutDashboard,
  LayoutGrid,
  ListChecks,
  ListPlus,
  MapPin,
  Milestone,
  ReceiptText,
  Sheet,
  ShieldCheck,
  SlidersHorizontal,
  Sparkles,
  Timer,
  UserCheck,
  UserRound,
  Users,
  Wallet,
  type LucideIcon,
} from "lucide-react";

/**
 * 功能清單(lib/modules.ts)的 icon 名稱 → 實際的圖示元件。
 *
 * 一個一個列出來、不整包引入 lucide-react:這張表之後也會被瀏覽器端的元件用到,
 * 整包引入會把一千多個圖示都打包進去。清單加了新圖示而這裡沒加,
 * lib/__tests__/module-cards.test.ts 會失敗。
 */
export const MODULE_ICONS: Record<string, LucideIcon> = {
  Award,
  Bell,
  Calculator,
  CalendarDays,
  CalendarHeart,
  CalendarOff,
  Camera,
  ChartColumn,
  ClipboardCheck,
  DoorOpen,
  UserPlus,
  FileText,
  FolderKanban,
  Gauge,
  HandCoins,
  HardHat,
  IdCard,
  KeyRound,
  Landmark,
  LayoutDashboard,
  ListChecks,
  ListPlus,
  MapPin,
  Milestone,
  ReceiptText,
  Sheet,
  ShieldCheck,
  SlidersHorizontal,
  Sparkles,
  Timer,
  UserCheck,
  UserRound,
  Users,
  Wallet,
};

/** 清單裡沒有對應圖示時用的(不該發生,有測試擋) */
export const FALLBACK_MODULE_ICON: LucideIcon = LayoutGrid;

export function moduleIcon(name: string): LucideIcon {
  return MODULE_ICONS[name] ?? FALLBACK_MODULE_ICON;
}
