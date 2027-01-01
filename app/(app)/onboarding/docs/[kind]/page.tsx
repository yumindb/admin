import { notFound, redirect } from "next/navigation";
import { onboardingAccess } from "@/lib/onboarding/access";
import { loadCurrentDocs } from "@/lib/onboarding/data";
import { DOC_LABEL, isHrDocKind } from "@/lib/onboarding/rules";
import { requirePage } from "@/lib/perms/page";
import { OnboardingCrumbs } from "../../ui";
import { DocEditor } from "./editor";

export const dynamic = "force-dynamic";

export default async function HrDocPage({ params }: { params: Promise<{ kind: string }> }) {
  const { actor } = await requirePage("/onboarding/docs/[kind]");
  const { kind } = await params;
  if (!isHrDocKind(kind)) notFound();
  if (!(await onboardingAccess(actor)).handle) redirect("/onboarding");
  const doc = (await loadCurrentDocs()).get(kind);
  return (
    <div className="mx-auto max-w-7xl">
      <OnboardingCrumbs current={DOC_LABEL[kind]} view="docs" />
      <h1 className="mb-5 text-2xl font-semibold text-primary md:text-3xl">{DOC_LABEL[kind]}</h1>
      <DocEditor kind={kind} baseId={doc?.id ?? null} body={doc?.body ?? ""} />
    </div>
  );
}
