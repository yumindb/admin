import Link from "next/link";
import { loadPunchPlaces } from "@/lib/attendance/settings";
import { requireAdminConsole } from "../../admin-ui";
import { PlacesEditor } from "./places-editor";

export const dynamic = "force-dynamic";

/** 固定打卡地點(辦公室、倉庫)。沒設的時候,打卡頁照舊用「不在任何工地」＋打字說明。 */
export default async function PunchPlacesPage() {
  await requireAdminConsole();
  const places = await loadPunchPlaces();
  return (
    <div className="mx-auto max-w-3xl">
      <nav className="mb-3 text-sm text-muted-foreground">
        <Link href="/admin/settings" className="hover:text-accent">設定</Link>
        <span className="mx-1.5">／</span>
        <span>固定打卡地點</span>
      </nav>
      <h1 className="mb-2 text-2xl font-semibold text-primary md:text-3xl">固定打卡地點</h1>
      <p className="mb-6 text-sm text-muted-foreground">
        加在這裡的地點，打卡時可以直接選。有設座標的話，人在附近會自動選好。
      </p>
      <PlacesEditor places={places} />
    </div>
  );
}
