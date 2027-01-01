import type { Plain } from "@/lib/onboarding/rules";
import { dayText } from "../requests/ui";
import { Card, Row } from "./rows";

export const contactText = (v: Plain, n: 1 | 2): string => {
  const name = v[`c${n}_name`];
  return name ? `${name}（${v[`c${n}_rel`] ?? ""}）${v[`c${n}_phone`] ?? ""}` : "";
};

/** 不用加密的那些欄位 */
export function PlainCard({ v, title = "基本資料" }: { v: Plain; title?: string }) {
  return (
    <Card title={title}>
      <Row label="生日">{v.birth && dayText(v.birth)}</Row>
      <Row label="手機">{v.phone}</Row>
      <Row label="電話">{v.tel}</Row>
      <Row label="地址">{v.addr}</Row>
      <Row label="學歷">{v.edu}</Row>
      <Row label="工作經驗">{v.work}</Row>
      <Row label="職安卡">{v.osh}</Row>
      <Row label="緊急聯絡人 1">{contactText(v, 1)}</Row>
      <Row label="緊急聯絡人 2">{contactText(v, 2)}</Row>
    </Card>
  );
}

