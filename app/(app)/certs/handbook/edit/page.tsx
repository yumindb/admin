import { redirect } from "next/navigation";
import { certAccess } from "@/lib/certs/access";
import { loadHandbook } from "@/lib/certs/data";
import { requirePage } from "@/lib/perms/page";
import { CertCrumbs } from "../../ui";
import { HandbookEditor } from "./editor";

export const dynamic = "force-dynamic";

export default async function HandbookEditPage() {
  const { actor } = await requirePage("/certs/handbook/edit");
  if ((await certAccess(actor)) !== "manage") redirect("/certs");
  const book = await loadHandbook();
  return (
    <div className="mx-auto max-w-7xl">
      <CertCrumbs current="改員工守則" />
      <h1 className="mb-5 text-2xl font-semibold text-primary md:text-3xl">{book ? "改員工守則" : "放上員工守則"}</h1>
      <HandbookEditor baseId={book?.id ?? null} body={book?.body ?? ""} />
    </div>
  );
}
