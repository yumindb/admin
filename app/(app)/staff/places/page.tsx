import { loadPunchPlaces } from "@/lib/attendance/settings";
import { requirePage } from "@/lib/perms/page";
import { PlacesEditor } from "./places-editor";

export const dynamic = "force-dynamic";

/** 固定打卡地點(辦公室、倉庫)。辦公室助理與核定人都能設 */
export default async function PunchPlacesPage() {
  await requirePage("/staff/places");
  const places = await loadPunchPlaces();
  return (
    <div className="mx-auto max-w-3xl">
      <h1 className="mb-2 text-2xl font-semibold text-primary md:text-3xl">打卡地點</h1>
      <p className="mb-6 text-base text-muted-foreground">
        辦公室、倉庫這種不是工地的地方。人在範圍內打卡，會自動選好。工地不用加，案件本來就選得到。
      </p>
      <PlacesEditor places={places} />
    </div>
  );
}
