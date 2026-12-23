"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { Input } from "@/components/ui/input";
import { CaseLocationPicker } from "@/components/case-location-picker";
import { MAX_PLACES, type PunchPlace } from "@/lib/attendance/places";
import { savePunchPlaceAction, setPunchPlaceActiveAction } from "./actions";

/** 一次只改一個:清單上按「修改」或「加一個地點」,那一格換成表單 */
export function PlacesEditor({ places }: { places: PunchPlace[] }) {
  const [editing, setEditing] = useState<string | null>(null);
  const [stopping, setStopping] = useState<PunchPlace | null>(null);
  const [pending, start] = useTransition();
  const router = useRouter();
  const active = places.filter((p) => p.active);
  const stopped = places.filter((p) => !p.active);

  function setActive(place: PunchPlace, next: boolean) {
    start(async () => {
      const res = await setPunchPlaceActiveAction(place.id, next);
      setStopping(null);
      if (!res.ok) {
        toast.error(res.error);
        return;
      }
      toast.success(next ? "已重新啟用" : "已停用");
      router.refresh();
    });
  }

  return (
    <div className="space-y-3">
      {active.length === 0 && editing !== "new" && (
        <p className="rounded-md border border-dashed border-border bg-surface px-4 py-8 text-center text-base text-muted-foreground">
          還沒有打卡地點。在辦公室或倉庫打卡的人，要自己打字說在哪裡。
        </p>
      )}
      {active.map((p) =>
        editing === p.id ? (
          <PlaceForm key={p.id} place={p} onDone={() => setEditing(null)} />
        ) : (
          <PlaceRow key={p.id} place={p}>
            <Button variant="outline" className="h-11" onClick={() => setEditing(p.id)}>
              修改
            </Button>
            <Button variant="outline" className="h-11 text-destructive" onClick={() => setStopping(p)}>
              停用
            </Button>
          </PlaceRow>
        ),
      )}
      {editing === "new" ? (
        <PlaceForm onDone={() => setEditing(null)} />
      ) : (
        places.length < MAX_PLACES && (
          <Button className="h-11" onClick={() => setEditing("new")}>
            加一個地點
          </Button>
        )
      )}
      {stopped.length > 0 && (
        <section className="pt-4">
          <h2 className="mb-2 text-base font-semibold text-primary">已停用</h2>
          <div className="space-y-3">
            {stopped.map((p) => (
              <PlaceRow key={p.id} place={p}>
                <Button variant="outline" className="h-11" disabled={pending} onClick={() => setActive(p, true)}>
                  重新啟用
                </Button>
              </PlaceRow>
            ))}
          </div>
        </section>
      )}
      <ConfirmDialog
        open={stopping !== null}
        title={`停用「${stopping?.name ?? ""}」？`}
        description="打卡時就選不到這裡了，以前的打卡紀錄不會變。之後可以重新啟用。"
        confirmText="停用"
        danger
        pending={pending}
        onConfirm={() => stopping && setActive(stopping, false)}
        onCancel={() => setStopping(null)}
      />
    </div>
  );
}

function PlaceRow({ place, children }: { place: PunchPlace; children: React.ReactNode }) {
  return (
    <div className="flex flex-wrap items-center gap-3 rounded-md border border-border bg-card px-4 py-3">
      <div className="min-w-0 flex-1 basis-48">
        <div className={`break-words text-base font-medium ${place.active ? "text-primary" : "text-muted-foreground"}`}>
          {place.name}
        </div>
        {place.address && <div className="break-words text-sm text-foreground">{place.address}</div>}
        <div className="text-sm text-muted-foreground">
          {place.lat === null ? "還沒設位置，打卡時要自己選" : `範圍 ${place.radius_m} 公尺`}
        </div>
      </div>
      <div className="flex gap-2">{children}</div>
    </div>
  );
}

function PlaceForm({ place, onDone }: { place?: PunchPlace; onDone: () => void }) {
  const router = useRouter();
  const [pending, start] = useTransition();
  const [name, setName] = useState(place?.name ?? "");
  const [address, setAddress] = useState(place?.address ?? "");

  return (
    <form
      noValidate
      onSubmit={(e) => {
        e.preventDefault();
        const fd = new FormData(e.currentTarget);
        const num = (k: string) => (fd.get(k) ? Number(fd.get(k)) : null);
        if (!name.trim()) {
          toast.error("要填名稱");
          return;
        }
        start(async () => {
          const res = await savePunchPlaceAction({
            id: place?.id,
            name: name.trim(),
            address: address.trim(),
            lat: num("lat"),
            lng: num("lng"),
            radius_m: num("geofence_radius_m") ?? 200,
          });
          if (!res.ok) {
            toast.error(res.error);
            return;
          }
          toast.success("已儲存");
          onDone();
          router.refresh();
        });
      }}
      className="space-y-4 rounded-md border border-border border-l-4 border-l-copper bg-card p-4 md:p-5"
    >
      <label className="block">
        <span className="mb-1 block text-sm font-medium text-primary">名稱</span>
        <Input
          value={name}
          onChange={(e) => setName(e.target.value)}
          maxLength={30}
          placeholder="例：辦公室"
          className="h-11 text-base"
        />
      </label>
      <label className="block">
        <span className="mb-1 block text-sm font-medium text-primary">地址</span>
        {/* 座標選擇那一塊用 name="location" 找地址 */}
        <Input
          name="location"
          value={address}
          onChange={(e) => setAddress(e.target.value)}
          maxLength={120}
          className="h-11 text-base"
        />
      </label>
      <CaseLocationPicker
        defaultLat={place?.lat ?? null}
        defaultLng={place?.lng ?? null}
        defaultRadius={place?.radius_m ?? 200}
        title="地圖上的位置"
        hint="人就在那裡的話，按「用我現在的位置」最快。也可以用地址查，或直接在地圖上點。"
        addressLabel="地址"
        withCurrentPosition
      />
      <div className="flex justify-end gap-3">
        <Button type="button" variant="outline" className="h-11" disabled={pending} onClick={onDone}>
          取消
        </Button>
        <Button type="submit" className="h-11 px-6" disabled={pending}>
          {pending ? "儲存中…" : "儲存"}
        </Button>
      </div>
    </form>
  );
}
