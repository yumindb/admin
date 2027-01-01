"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { settleCompAction } from "./actions";

/** 沒休完的補休改發加班費 */
export function SettleButton({
  userId,
  name,
  hours,
  amount,
  month,
  blocked,
}: {
  userId: string;
  name: string;
  hours: number;
  amount: number;
  month: string;
  /** 還有補休假單在簽核中 */
  blocked: boolean;
}) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [pending, start] = useTransition();
  if (blocked) return <span className="text-sm text-muted-foreground">有補休假單在簽核中，簽完才能結清</span>;
  return (
    <>
      <button
        type="button"
        onClick={() => setOpen(true)}
        className="inline-flex h-11 items-center rounded-md border border-border bg-white px-5 text-sm text-foreground hover:border-accent"
      >
        結清，改發加班費
      </button>
      <ConfirmDialog
        open={open}
        title={`結清${name}的補休`}
        description="照加班那天的月薪、平日加班的倍率算，寫進加減項。要反悔就到加減項刪掉那一筆，時數會還回去。"
        details={[
          { label: "沒休完的補休", value: `${hours} 小時` },
          { label: "改發加班費", value: `${amount.toLocaleString("en-US")} 元` },
          { label: "算進哪個月的薪水", value: `${month.slice(0, 4)} 年 ${Number(month.slice(5))} 月` },
        ]}
        confirmText="結清"
        pending={pending}
        onCancel={() => setOpen(false)}
        onConfirm={() =>
          start(async () => {
            const res = await settleCompAction({ userId, amount, month });
            if (res.ok) {
              toast.success(`已結清，寫進 ${Number(month.slice(5))} 月的加減項`);
              setOpen(false);
            } else toast.error(res.error);
            router.refresh();
          })
        }
      />
    </>
  );
}
