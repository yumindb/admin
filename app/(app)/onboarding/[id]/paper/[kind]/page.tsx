import { notFound, redirect } from "next/navigation";
import { SignedPaper } from "@/components/signed-paper";
import { links } from "@/lib/links";
import { onboardingAccess } from "@/lib/onboarding/access";
import { loadOnboarding } from "@/lib/onboarding/data";
import { DOC_LABEL, isDocKind } from "@/lib/onboarding/rules";
import { requirePage } from "@/lib/perms/page";
import { OnboardingCrumbs } from "../../../ui";

export const dynamic = "force-dynamic";

export default async function OnboardingPaperPage({ params }: { params: Promise<{ id: string; kind: string }> }) {
  const { actor } = await requirePage("/onboarding/[id]/paper/[kind]");
  const { id, kind } = await params;
  const row = /^[0-9a-f-]{36}$/i.test(id) && isDocKind(kind) ? await loadOnboarding(id) : null;
  if (!row || !isDocKind(kind) || !row.docs.some((d) => d.kind === kind)) notFound();
  if (!(await onboardingAccess(actor)).review) redirect(links.onboarding(id));
  return (
    <div className="mx-auto max-w-7xl">
      <OnboardingCrumbs current={`${row.full_name}・${DOC_LABEL[kind]}`} />
      <SignedPaper row={row} kind={kind} />
    </div>
  );
}
