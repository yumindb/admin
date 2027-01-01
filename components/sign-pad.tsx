"use client";

import { useEffect, useImperativeHandle, useRef, type Ref } from "react";
import SignatureCanvas from "react-signature-canvas";
import { BRAND } from "@/lib/brand-colors";
import { readRememberedSig } from "@/lib/remembered-signature";

/** 取得簽名圖(PNG data URL);還沒簽 → null */
export type SignPadHandle = { read: () => string | null };

/** 本人簽名的格子。一小時內在這台裝置簽過、而且勾了「下次也用」的,自動帶出來 */
export function SignPad({ accountId, disabled, ref }: { accountId: string; disabled?: boolean; ref: Ref<SignPadHandle> }) {
  const sig = useRef<SignatureCanvas>(null);
  useEffect(() => {
    const stored = readRememberedSig(accountId);
    if (stored) sig.current?.fromDataURL(stored.dataUrl);
  }, [accountId]);
  useImperativeHandle(ref, () => ({
    read: () => (!sig.current || sig.current.isEmpty() ? null : sig.current.toDataURL("image/png")),
  }));
  return (
    <div>
      <div className="flex items-center justify-between">
        <span className="text-sm font-medium">本人簽名</span>
        <button
          type="button"
          onClick={() => sig.current?.clear()}
          disabled={disabled}
          className="inline-flex min-h-11 items-center px-2 text-sm text-muted-foreground hover:text-accent"
        >
          清除重簽
        </button>
      </div>
      <div className="rounded-md border border-border bg-white" style={{ touchAction: "none" }}>
        <SignatureCanvas
          ref={sig}
          penColor={BRAND.navy}
          minWidth={2}
          maxWidth={4}
          clearOnResize={false}
          canvasProps={{ className: "w-full", style: { width: "100%", height: "clamp(160px, 26vh, 240px)", touchAction: "none" } }}
        />
      </div>
    </div>
  );
}
