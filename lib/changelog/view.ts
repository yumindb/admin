import type { UserRole } from "@/lib/types";
import { TRIAL, VERSIONS, type NoteSection, type VersionNote } from "./notes";

/** 畫面上的一段(拿掉 who — 那是給程式篩選用的) */
export type SectionView = Pick<NoteSection, "title" | "items">;
export type ChangelogView = {
  /** 還在測試站試用的;正式站永遠是空的 */
  trial: SectionView[];
  versions: { version: string; date: string; sections: SectionView[] }[];
};

export const CURRENT_VERSION = VERSIONS[0].version;

const pick = (sections: readonly NoteSection[], role: UserRole): SectionView[] =>
  sections.filter((s) => s.who.includes(role)).map(({ title, items }) => ({ title, items }));

/**
 * 這個角色看得到的版次紀錄。整版都跟他無關的不列,只有最新那一版例外(sections 是空的)—
 * 頁尾寫的就是那個版號,清單裡要找得到。
 */
export function changelogFor(
  role: UserRole,
  opts: { trial: boolean },
  source: { trial: readonly NoteSection[]; versions: readonly VersionNote[] } = {
    trial: TRIAL,
    versions: VERSIONS,
  },
): ChangelogView {
  return {
    trial: opts.trial ? pick(source.trial, role) : [],
    versions: source.versions
      .map((v) => ({ version: v.version, date: v.date, sections: pick(v.sections, role) }))
      .filter((v, i) => i === 0 || v.sections.length > 0),
  };
}

/**
 * 「看到哪裡了」的記號 — 跟瀏覽器裡存的不同就亮「有更新」。
 * 只看這個角色看得到的內容:跟他無關的更新不會亮。
 */
export function changelogMark(view: ChangelogView): string {
  const latest = view.versions.find((v) => v.sections.length > 0);
  return [latest?.version ?? "", ...view.trial.map((s) => s.title)].join("|");
}
