import type { UserRole } from "@/lib/types";
import {
  TEST_DAYS,
  VERSIONS,
  type NoteSection,
  type TestDay,
  type VersionNote,
} from "./notes";

/** 畫面上的一段(拿掉 who — 那是給程式篩選用的) */
export type SectionView = Pick<NoteSection, "title" | "items"> & { live?: string };
export type ChangelogView = {
  /** 測試站每天的調整;正式站永遠是空的 */
  testDays: { date: string; sections: SectionView[] }[];
  versions: { version: string; date: string; sections: SectionView[] }[];
};

export const CURRENT_VERSION = VERSIONS[0].version;

/** 核定人每一段都看得到(含「後端：…」),其他角色只看跟自己有關的 */
const pick = (
  sections: readonly (NoteSection & { live?: string })[],
  role: UserRole,
): SectionView[] =>
  sections
    .filter((s) => role === "owner" || s.who.includes(role))
    .map(({ title, items, live }) => ({ title, items, ...(live ? { live } : {}) }));

/**
 * 這個角色看得到的版次紀錄。整版(整天)都跟他無關的不列,只有正式站最新那一版例外
 * (sections 是空的)— 頁尾寫的就是那個版號,清單裡要找得到。
 */
export function changelogFor(
  role: UserRole,
  opts: { testSite: boolean },
  source: { testDays: readonly TestDay[]; versions: readonly VersionNote[] } = {
    testDays: TEST_DAYS,
    versions: VERSIONS,
  },
): ChangelogView {
  return {
    testDays: opts.testSite
      ? source.testDays
          .map((d) => ({ date: d.date, sections: pick(d.sections, role) }))
          .filter((d) => d.sections.length > 0)
      : [],
    versions: source.versions
      .map((v) => ({ version: v.version, date: v.date, sections: pick(v.sections, role) }))
      .filter((v, i) => i === 0 || v.sections.length > 0),
  };
}

/**
 * 「看到哪裡了」的記號 — 跟瀏覽器裡存的不同就亮「有更新」。
 * 只看這個角色看得到的內容:跟他無關的更新不會亮。
 * 測試站看最新那一天的標題,同一天又多一段也會亮;補標「已上正式站」不會亮。
 */
export function changelogMark(view: ChangelogView): string {
  const latest = view.versions.find((v) => v.sections.length > 0);
  const day = view.testDays[0];
  return [latest?.version ?? "", ...(day ? [day.date, ...day.sections.map((s) => s.title)] : [])].join("|");
}
