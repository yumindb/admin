"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { Input } from "@/components/ui/input";
import { CaseLocationPicker } from "@/components/case-location-picker";
import { MAX_PLACES, type PunchPlace } from "@/lib/attendance/places";
import { removePunchPlaceAction, savePunchPlaceAction } from "../../actions";

/** 一次只改一個:清單上按「修改」或「加一個地點」,那一格換成表單 */
export function PlacesEditor({ places }: { places: PunchPlace[] }) {
  const [editing, setEditing] = useState<string | null>(null);
  const [removing, setRemoving] = useState<PunchPlace | null>(null);
  const [pending, start] = useTransition();
  const router = useRouter();

  return (
    <div className="space-y-3">
      {places.length === 0 && editing !== "new" && (
        <p className="rounded-md border border-dashed border-border bg-surface px-4 py-8 text-center text-base text-muted-foreground">
          還沒有固定地點。沒有設的時候，打卡要自己打字說在哪裡。
        </p>
      )}
      {places.map((p) =>
        editing === p.id ? (
          <PlaceForm key={p.id} place={p} onDone={() => setEditing(null)} />
        ) : (
          <div
            key={p.id}
            className="flex flex-wrap items-center gap-3 rounded-md border border-border bg-card px-4 py-3"
          >
            <div className="min-w-0 flex-1 basis-40">
              <div className="break-words text-base font-medium text-primary">{p.name}</div>
              <div className="text-sm text-muted-foreground">
                {p.lat === null ? "沒有座標，打卡時自己選" : `有座標，範圍 ${p.radius_m} 公尺`}
              </div>
            </div>
            <div className="flex gap-2">
              <Button variant="outline" className="h-11" onClick={() => setEditing(p.id)}>
                修改
              </Button>
              <Button variant="outline" className="h-11 text-destructive" onClick={() => setRemoving(p)}>
                拿掉
              </Button>
            </div>
          </div>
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
      <ConfirmDialog
        open={removing !== null}
        title={`拿掉「${removing?.name ?? ""}」？`}
        description="打卡時就選不到這裡了。以前打在這裡的紀錄不會變。"
        confirmText="拿掉"
        danger
        pending={pending}
        onConfirm={() =>
          start(async () => {
            if (!removing) return;
            const res = await removePunchPlaceAction(removing.id);
            setRemoving(null);
            if (!res.ok) {
              toast.error(res.error);
              return;
            }
            toast.success("已拿掉");
            router.refresh();
          })
        }
        onCancel={() => setRemoving(null)}
      />
    </div>
  );
}

function PlaceForm({ place, onDone }: { place?: PunchPlace; onDone: () => void }) {
  const router = useRouter();
  const [pending, start] = useTransition();
  const [name, setName] = useState(place?.name ?? "");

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
        <span className="mb-1 block text-sm font-medium text-primary">地址（只用來查座標，不會存）</span>
        <Input name="location" className="h-11 text-base" />
      </label>
      <CaseLocationPicker
        defaultLat={place?.lat ?? null}
        defaultLng={place?.lng ?? null}
        defaultRadius={place?.radius_m ?? 200}
        title="座標（選填）"
        hint="用地址查、貼 Google Maps 連結、或直接在地圖上點，選一種就好。"
        addressLabel="地址"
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
