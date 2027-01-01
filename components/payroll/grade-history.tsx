import { gradeName, type GradeChange } from "@/lib/payroll/grades";

const day = (d: string) => d.replaceAll("-", "/");

/** 調整職等的紀錄:誰提的、誰核的、為什麼(日薪職等、人員管理共用) */
export function GradeHistory({ changes }: { changes: readonly GradeChange[] }) {
  return (
    <ul className="divide-y divide-divider rounded-md border border-border">
      {changes.map((c) => (
        <li key={c.id} className="px-4 py-2.5 text-sm">
          <p className="text-foreground">
            {gradeName(c.from)} → {gradeName(c.to)}
            <span className="ml-2 text-muted-foreground">{c.reason}</span>
          </p>
          <p className="tabular-nums text-muted-foreground">
            {day(c.proposedOn)} {c.proposedBy ?? "—"} 提出
            {c.decidedOn && `，${day(c.decidedOn)} ${c.decidedBy ?? "—"} ${c.status === "approved" ? "核定" : "退回"}`}
            {c.status === "pending" && "，等核定"}
          </p>
        </li>
      ))}
    </ul>
  );
}
