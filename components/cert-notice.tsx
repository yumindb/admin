import Link from "next/link";
import { ChevronRight } from "lucide-react";
import type { Actor } from "@/lib/auth/require-role";
import { loadCertTodo, loadMyExpiring } from "@/lib/certs/data";
import { todayLocalDate } from "@/lib/daily-log";
import { hasPerm } from "@/lib/perms/server";

/** 守則還沒簽、公司送訓要簽約或上傳、自己的證照快到期:首頁與打卡頁最上面,一件事一行。沒有就不出現 */
export async function CertNotice({ actor, className }: { actor: Actor; className?: string }) {
  const today = todayLocalDate();
  const [on, todo, expiring] = await Promise.all([
    hasPerm(actor, "mod.certs"),
    loadCertTodo(actor.id),
    loadMyExpiring(actor.id, today),
  ]);
  if (!on) return null;
  const rows: { href: string; text: string }[] = [
    ...(todo.handbook ? [{ href: "/certs/handbook", text: "員工守則有更新，請看完簽名" }] : []),
    ...(todo.mine > 0 ? [{ href: "/certs", text: `有 ${todo.mine} 張證照要處理` }] : []),
    ...expiring.map((c) => {
      const day = `${Number(c.exp_on.slice(5, 7))}/${Number(c.exp_on.slice(8))}`;
      return { href: "/certs", text: `${c.name} ${day} ${c.exp_on < today ? "已經過期" : "到期"}，請跟會計安排回訓` };
    }),
  ];
  if (rows.length === 0) return null;
  return (
    <div className={`space-y-2 ${className ?? ""}`}>
      {rows.map((r) => (
        <Link
          key={r.text}
          href={r.href}
          className="flex min-h-12 items-center gap-3 rounded-md border border-border border-l-4 border-l-warning bg-card px-4 py-2 text-base text-foreground hover:border-copper"
        >
          <span className="min-w-0 flex-1 break-words">{r.text}</span>
          <ChevronRight className="size-5 shrink-0 text-faint" aria-hidden />
        </Link>
      ))}
    </div>
  );
}
