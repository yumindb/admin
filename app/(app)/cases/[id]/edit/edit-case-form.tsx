"use client";

import { CaseForm, type CaseFormDefaults, type CaseFormState } from "@/components/case-form";
import { updateCaseAction } from "./actions";
import { links } from "@/lib/links";

export function EditCaseForm({
  caseId,
  defaults,
}: {
  caseId: string;
  defaults: CaseFormDefaults;
}) {
  const wrapped = async (
    state: CaseFormState,
    formData: FormData
  ): Promise<CaseFormState> => {
    formData.set("caseId", caseId);
    return updateCaseAction(state, formData);
  };
  return (
    <CaseForm
      action={wrapped}
      defaults={defaults}
      cancelHref={links.case(caseId)}
    />
  );
}
