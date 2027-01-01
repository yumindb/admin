import Link from "next/link";
import { notFound } from "next/navigation";
import { SignedPaper } from "@/components/signed-paper";
import { loadMyOnboarding } from "@/lib/onboarding/data";
import { DOC_LABEL, isDocKind } from "@/lib/onboarding/rules";
import { requirePage } from "@/lib/perms/page";

export const dynamic = "force-dynamic";

/** 自己報到時簽的契約、守則、職務說明書、個資同意書 */
export default async function MyPaperPage({ params }: { params: Promise<{ kind: string }> }) {
  const { actor } = await requirePage("/me/papers/[kind]");
  const { kind } = await params;
  const row = isDocKind(kind) ? await loadMyOnboarding(actor.id) : null;
  if (!row || !isDocKind(kind) || !row.docs.some((d) => d.kind === kind)) notFound();
  return (
    <div className="mx-auto max-w-7xl">
      <nav className="mb-3 text-sm text-muted-foreground print:hidden">
        <Link href="/me" className="hover:text-accent">
          我的資料
        </Link>
        <span className="mx-1.5">／</span>
        <span>{DOC_LABEL[kind]}</span>
      </nav>
      <SignedPaper row={row} kind={kind} />
    </div>
  );
}
