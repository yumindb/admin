"use client";

import { useEffect, useRef, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import SignatureCanvas from "react-signature-canvas";
import { Modal } from "@/components/payroll/modal";
import { BRAND } from "@/lib/brand-colors";
import { links } from "@/lib/links";
import { readRememberedSig } from "@/lib/remembered-signature";
import { ADVANCE_AGREE, ADVANCE_REASON_MAX, advanceProblem } from "@/lib/requests/advance";
import { useBodyScrollLock } from "@/lib/use-modal-behavior";
import { previewAdvanceAction, submitAdvanceAction } from "../actions";

const field =
  "block h-12 w-full rounded-md border border-border bg-white px-3 text-base outline-none focus-visible:border-accent focus-visible:ring-2 focus-visible:ring-accent/30";
const big =
  "block h-14 w-full rounded-md bg-primary text-lg font-semibold text-primary-foreground shadow-sm transition-all hover:bg-primary/90 active:scale-[0.99] disabled:cursor-not-allowed disabled:opacity-50";

const digits = (s: string) => s.replace(/[^0-9]/g, "").slice(0, 8);

type Preview = { needPlan: boolean; plan: string };

export function AdvanceForm({ accountId }: { accountId: string }) {
  const [amount, setAmount] = useState("");
  const [reason, setReason] = useState("");
  const [per, setPer] = useState("");
  /** 是哪一組金額算出來的:正在打字時舊的不能拿來簽 */
  const [preview, setPreview] = useState<(Preview & { of: string }) | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [signing, setSigning] = useState(false);

  const key = `${Number(amount) || 0}/${Number(per) || 0}`;
  const fresh = preview?.of === key ? preview : null;
  const needPlan = preview?.needPlan ?? false;

  // 停手 0.4 秒再問伺服器;上限只有伺服器知道
  useEffect(() => {
    if (!Number(amount)) return;
    let live = true;
    const t = setTimeout(async () => {
      const res = await previewAdvanceAction({ amount: Number(amount), per: Number(per) || 0 });
      if (!live) return;
      if (res.ok) setPreview({ needPlan: res.needPlan, plan: res.plan, of: key });
      else setError(res.error);
    }, 400);
    return () => {
      live = false;
      clearTimeout(t);
    };
  }, [amount, per, key]);

  const edit = (set: (v: string) => void) => (v: string) => {
    setError(null);
    set(v);
  };

  function next() {
    const problem = advanceProblem({ amount: Number(amount), reason, needPlan, per: Number(per) });
    if (problem) return setError(problem);
    if (!fresh?.plan) return setError("正在算怎麼扣回，請再按一次");
    setError(null);
    setSigning(true);
  }

  return (
    <div className="max-w-xl space-y-4">
      <label className="block text-sm font-medium text-foreground">
        預支金額
        <span className="mt-1.5 flex items-center gap-2">
          <input
            inputMode="numeric"
            value={amount}
            onChange={(e) => edit(setAmount)(digits(e.target.value))}
            className={`${field} tabular-nums`}
          />
          <span className="shrink-0 text-base font-normal text-muted-foreground">元</span>
        </span>
      </label>
      <label className="block text-sm font-medium text-foreground">
        為什麼要預支
        <textarea
          rows={2}
          value={reason}
          maxLength={ADVANCE_REASON_MAX}
          onChange={(e) => edit(setReason)(e.target.value)}
          className="mt-1.5 block w-full resize-y rounded-md border border-border bg-white px-3 py-2.5 text-base outline-none focus-visible:border-accent focus-visible:ring-2 focus-visible:ring-accent/30"
        />
      </label>

      {needPlan && Number(amount) > 0 && (
        <div className="rounded-lg border border-border border-l-4 border-l-warning bg-card p-4">
          <label className="block text-sm font-medium text-foreground">
            這個金額要寫還款計畫：每個月從薪水扣多少
            <span className="mt-1.5 flex items-center gap-2">
              <input
                inputMode="numeric"
                value={per}
                onChange={(e) => edit(setPer)(digits(e.target.value))}
                className={`${field} tabular-nums`}
              />
              <span className="shrink-0 text-base font-normal text-muted-foreground">元</span>
            </span>
          </label>
        </div>
      )}

      <dl className="divide-y divide-border rounded-lg border border-border bg-surface text-sm">
        <div className="px-4 py-3">
          <dt className="text-muted-foreground">怎麼扣回</dt>
          <dd className="mt-0.5 text-base text-foreground" aria-live="polite">
            {!Number(amount)
              ? "填金額後，系統會排出來"
              : !fresh
                ? "計算中…"
                : fresh.plan || (Number(per) > Number(amount) ? "每個月扣的比預支的還多" : "填每個月扣多少，系統會排出來")}
          </dd>
        </div>
        <div className="px-4 py-3">
          <dt className="text-muted-foreground">匯到哪裡</dt>
          <dd className="mt-0.5 text-base text-foreground">本人的薪水帳戶</dd>
        </div>
      </dl>

      {error && !signing && (
        <p className="rounded-md border border-border border-l-4 border-l-destructive bg-card px-3 py-2 text-sm text-destructive">{error}</p>
      )}
      <button type="button" onClick={next} className={big}>
        下一步：簽名
      </button>
      {signing && fresh && (
        <SignSheet
          accountId={accountId}
          amount={Number(amount)}
          per={needPlan ? Number(per) : 0}
          reason={reason.trim()}
          plan={fresh.plan}
          onClose={() => setSigning(false)}
        />
      )}
    </div>
  );
}

function SignSheet({
  accountId,
  amount,
  per,
  reason,
  plan,
  onClose,
}: {
  accountId: string;
  amount: number;
  per: number;
  reason: string;
  plan: string;
  onClose: () => void;
}) {
  const router = useRouter();
  const sig = useRef<SignatureCanvas>(null);
  const [agree, setAgree] = useState([false, false]);
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();
  useBodyScrollLock(true);
  // 一小時內在這台裝置簽過、而且勾了「下次也用」的,帶出來
  useEffect(() => {
    const stored = readRememberedSig(accountId);
    if (stored) sig.current?.fromDataURL(stored.dataUrl);
  }, [accountId]);

  function submit() {
    if (!agree.every(Boolean)) return setError("兩項都要勾同意");
    if (!sig.current || sig.current.isEmpty()) return setError("還沒簽名");
    const signature = sig.current.toDataURL("image/png");
    setError(null);
    start(async () => {
      const res = await submitAdvanceAction({ amount, per, reason, seenPlan: plan, agree: [true, true], signature });
      if (res.ok) router.push(links.request(res.id));
      else setError(res.error);
    });
  }

  return (
    <Modal
      wide
      title="確認並簽名"
      onClose={pending ? () => {} : onClose}
      footer={
        <button type="button" onClick={submit} disabled={pending} className={big}>
          {pending ? "送出中…" : "送出申請"}
        </button>
      }
    >
      <dl className="space-y-2 text-base">
        <div className="flex gap-3">
          <dt className="w-20 shrink-0 text-muted-foreground">預支金額</dt>
          <dd className="font-semibold tabular-nums text-primary">{amount.toLocaleString("zh-TW")} 元</dd>
        </div>
        <div className="flex gap-3">
          <dt className="w-20 shrink-0 text-muted-foreground">原因</dt>
          <dd className="min-w-0 break-words">{reason}</dd>
        </div>
        <div className="flex gap-3">
          <dt className="w-20 shrink-0 text-muted-foreground">怎麼扣回</dt>
          <dd className="min-w-0">{plan}</dd>
        </div>
      </dl>
      <div className="mt-4 space-y-1 border-t border-divider pt-3">
        {ADVANCE_AGREE.map((text, i) => (
          <label key={text} className="flex min-h-11 cursor-pointer items-start gap-3 py-2 text-base">
            <input
              type="checkbox"
              checked={agree[i]}
              onChange={(e) => {
                setError(null);
                setAgree(agree.map((a, j) => (j === i ? e.target.checked : a)));
              }}
              className="mt-0.5 size-6 shrink-0 accent-primary"
            />
            <span>{text}</span>
          </label>
        ))}
      </div>
      <div className="mt-3">
        <div className="flex items-center justify-between">
          <span className="text-sm font-medium">本人簽名</span>
          <button
            type="button"
            onClick={() => sig.current?.clear()}
            disabled={pending}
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
      {error && <p className="mt-3 text-sm text-destructive">{error}</p>}
    </Modal>
  );
}
