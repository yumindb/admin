"use client";

import { useState, useTransition } from "react";
import type { Secret } from "@/lib/onboarding/rules";
import { quiet } from "../leaving/controls";
import { revealDetailsAction, revealOnboardingAction } from "./actions";
import { Card, Row } from "./rows";

/**
 * 身分證、薪水帳戶、健康資料:先遮住,按了才給看,而且每次都留紀錄。
 * masked 是伺服器算好的遮住版本(只有最後 4 碼),完整的內容按下去才從伺服器拿。
 */
export function PrivateCard({
  of,
  masked,
  files,
  health,
}: {
  of: { onboarding: string } | { employee: string };
  masked: { idno: string; bank: string; account: string };
  /** 證件的連結(打開也會留紀錄) */
  files: { text: string; href: string }[];
  /** full 看得到、filled 只知道填了(協理) */
  health: "full" | "filled";
}) {
  const [secret, setSecret] = useState<Secret | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();
  const show = () =>
    start(async () => {
      setError(null);
      const res = "onboarding" in of ? await revealOnboardingAction(of.onboarding) : await revealDetailsAction(of.employee);
      if (res.ok) setSecret(res.secret);
      else setError(res.error);
    });
  const note = (v?: string, more?: string) => (v ? (more ? `${v}：${more}` : v) : "沒填");
  return (
    <Card
      title="證件、帳戶、健康"
      aside={
        secret ? (
          <button type="button" onClick={() => setSecret(null)} className={`${quiet} print:hidden`}>
            收起來
          </button>
        ) : (
          <button type="button" onClick={show} disabled={pending} className={`${quiet} print:hidden`}>
            {pending ? "讀取中…" : "看完整內容（會留紀錄）"}
          </button>
        )
      }
    >
      {error && <p className="px-4 py-2.5 text-sm text-destructive">{error}</p>}
      <Row label="身分證號碼">{secret ? secret.idno : masked.idno}</Row>
      <Row label="薪水帳戶">{secret ? [secret.bank, secret.account].filter(Boolean).join(" ") : [masked.bank, masked.account].filter(Boolean).join(" ")}</Row>
      {health === "filled" ? (
        <Row label="健康資料">已填，由會計保管</Row>
      ) : secret ? (
        <>
          <Row label="血型">{secret.blood}</Row>
          <Row label="重大疾病">{note(secret.ill, secret.ill_note)}</Row>
          <Row label="勞工傷害">{note(secret.injury, secret.injury_note)}</Row>
        </>
      ) : (
        <Row label="健康資料">另外保管，按右上角才看得到</Row>
      )}
      {files.length > 0 && (
        <div className="flex flex-wrap gap-2 px-4 py-3 print:hidden">
          {files.map((f) => (
            <a
              key={f.href}
              href={f.href}
              target="_blank"
              rel="noopener"
              className="inline-flex min-h-11 items-center rounded-md border border-border px-4 text-sm text-primary hover:border-copper"
            >
              {f.text}
            </a>
          ))}
        </div>
      )}
    </Card>
  );
}
