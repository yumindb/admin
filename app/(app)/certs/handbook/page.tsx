import { PrintButton } from "@/components/print-button";
import { loadHandbook, loadMyHandbookSign } from "@/lib/certs/data";
import { requirePage } from "@/lib/perms/page";
import { Empty, dayText } from "../../requests/ui";
import { AgreeAndSign } from "../controls";
import { CertCrumbs } from "../ui";
import { HandbookText } from "./text";

export const dynamic = "force-dynamic";

/** 員工守則全文;最下面簽名(要看到最後才簽得到) */
export default async function HandbookPage() {
  const { actor } = await requirePage("/certs/handbook");
  const book = await loadHandbook();
  const signedOn = book ? await loadMyHandbookSign(book.id, actor.id) : null;
  return (
    <div className="mx-auto max-w-3xl">
      <CertCrumbs current="員工守則" />
      <div className="mb-6 flex items-start justify-between gap-3">
        <div>
          <h1 className="text-2xl font-semibold text-primary md:text-3xl">員工守則</h1>
          {book && <p className="mt-1 text-sm tabular-nums text-muted-foreground">{dayText(book.version)} 版</p>}
        </div>
        {book && (
          <span className="max-md:hidden print:hidden">
            <PrintButton />
          </span>
        )}
      </div>
      {!book ? (
        <Empty title="公司還沒有放員工守則" />
      ) : (
        <>
          {book.changes && !signedOn && (
            <div className="mb-6 rounded-md border border-border border-l-4 border-l-copper bg-card px-4 py-3 print:hidden">
              <p className="text-sm font-medium text-primary">這次改了什麼</p>
              <p className="mt-0.5 whitespace-pre-line text-base text-foreground">{book.changes}</p>
            </div>
          )}
          <HandbookText body={book.body} />
          {actor.role !== "owner" && (
            <section className="mt-8 border-t border-border pt-6">
              {signedOn ? (
                <p className="text-base tabular-nums text-success">{dayText(signedOn)} 已簽名</p>
              ) : (
                <AgreeAndSign accountId={actor.id} what="handbook" id={book.id} text="我已經看過，同意遵守" />
              )}
            </section>
          )}
        </>
      )}
    </div>
  );
}
