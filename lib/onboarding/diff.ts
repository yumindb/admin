import type { DetailEdit } from "./data";
import { FIELD_LABEL, isHealth, maskTail, type FieldKey, type Fields, type PlainKey, type Secret, type SecretKey } from "./rules";

export type DiffLine = { key: FieldKey; label: string; from: string; to: string };

/**
 * 一次更新改了哪幾項。帳號只露最後 4 碼;健康資料不寫內容,只寫「有更新」—
 * 要看內容的人按「看完整內容」,那邊會留紀錄。
 */
export function diffLines(edit: Pick<DetailEdit, "next_form" | "old_form" | "secret_keys">, next: Secret, old: Secret): DiffLine[] {
  const plain = Object.keys(edit.next_form)
    .filter((k) => k !== "health_ok")
    .map((k) => ({
      key: k as FieldKey,
      label: FIELD_LABEL[k as PlainKey] ?? k,
      from: edit.old_form[k as PlainKey] ?? "",
      to: edit.next_form[k as PlainKey] ?? "",
    }));
  const show = (k: SecretKey, v: Fields) => (isHealth(k) ? "" : k === "bank" ? (v.bank ?? "") : maskTail(v[k]));
  const secret = (edit.secret_keys as SecretKey[])
    .filter((k) => k !== "ill_note")
    .map((k) => ({
      key: k as FieldKey,
      label: FIELD_LABEL[k] ?? k,
      from: show(k, old),
      to: isHealth(k) ? "有更新" : show(k, next),
    }));
  // 只改了「病名、藥」也要看得出來
  if (edit.secret_keys.includes("ill_note") && !edit.secret_keys.includes("ill")) {
    secret.push({ key: "ill", label: FIELD_LABEL.ill, from: "", to: "有更新" });
  }
  return [...plain, ...secret];
}
