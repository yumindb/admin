import Link from "next/link";
import { ChevronRight } from "lucide-react";
import type { Actor } from "@/lib/auth/require-role";
import { loadCertTodo } from "@/lib/certs/data";
import { hasPerm } from "@/lib/perms/server";

/** 守則還沒簽、公司送訓要簽約或上傳:首頁與打卡頁最上面的一行。沒有就不出現(數字跟導覽列同一次查詢) */
export async function CertNotice({ actor, className }: { actor: Actor; className?: string }) {
  const [on, todo] = await Promise.all([hasPerm(actor, "mod.certs"), loadCertTodo(actor.id)]);
  if (!on || (!todo.handbook && todo.mine === 0)) return null;
  return (
    <Link
      href={todo.handbook ? "/certs/handbook" : "/certs"}
      className={`flex min-h-12 items-center gap-3 rounded-md border border-border border-l-4 border-l-warning bg-card px-4 py-2 text-base text-foreground hover:border-copper ${className ?? ""}`}
    >
      <span className="min-w-0 flex-1">{todo.handbook ? "員工守則有更新，請看完簽名" : `有 ${todo.mine} 張證照要處理`}</span>
      <ChevronRight className="size-5 shrink-0 text-faint" aria-hidden />
    </Link>
  );
}
