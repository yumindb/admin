import { STAGE_FOR_ROLE } from "@/lib/approvals/stages";
import {
  ALL_PAGES,
  ALL_ROLES,
  MODULES,
  ZONE_LABEL,
  hasPagePerm,
  modPerm,
  pageOpens,
  permDef,
  type ModuleDef,
  type ModuleZone,
  type ResolvedPage,
} from "@/lib/modules";
import { ZONE_PAGES, type NavZoneKey } from "@/lib/nav";
import type { PermSet } from "@/lib/perms/effective";
import type { UserRole } from "@/lib/types";

/**
 * 「全部功能」頁的卡片 — 由功能清單(lib/modules.ts)+ 這個人的有效權限算出來(純函式,沒有 I/O)。
 *
 * 一個功能一張卡片,三種結果:
 *   - 可以用   → 依清單的分區排;整張卡片連到入口頁,底下列出這個人開得了的子頁
 *   - 未開通   → 收在最下面、不能點(之後的「申請開通」按鈕就加在這種卡片上)
 *   - 不出現   → 只有系統管理者能用的(系統監控)、選單上本來就不公開的(預計時程)、
 *                跟著角色走而這個角色不可能有的(現場人員的「簽核」)、
 *                以及清單上指定鎖頭只給某些角色看的(財務系統、投標估價),沒有的人連鎖頭都看不到
 *
 * 分區裡有分組的(目前是人事)照左側選單的分組與順序排(lib/nav.ts 的 ZONE_PAGES),兩邊同一份。
 * 入口只負責轉址的功能(薪資,清單標 cardPerPage)不畫成一張,底下每一頁各一張。
 *
 * 另外一種:沒有這個功能、但有它底下某一頁(工地主任沒有「簽核」,但有「我簽過的」)
 *   → 卡片改用那一頁的名稱與說明,連到那一頁。
 *
 * 「開得了」= 有那一頁的權限,而且頁面自己的檢查(pageOpens,跟 requirePage 同一條)也過。
 * 所以卡片上出現的每一個連結,這個人都點得進去。
 */
export type CardBadgeSource = "approvals" | "leaves" | "overtime" | "requests" | "leaving" | "onboarding" | "certs" | "grades" | "dayCheck" | "messages";

export type ModuleCardLink = { href: string; title: string };

export type ModuleCardModel = {
  /** 功能清單的 key;一頁一張的是 `<功能 key>:<網址>` */
  key: string;
  /** 分區裡的哪一組(跟左側選單同一組);沒有 = 這一區不分組,或不屬於任何一組 */
  group?: string;
  title: string;
  desc: string;
  /** lucide-react 的圖示名稱 */
  icon: string;
  zone: ModuleZone;
  locked: boolean;
  /** 整張卡片連到哪;未開通的是 null */
  href: string | null;
  /** 卡片裡的小連結(這個人開得了的子頁) */
  links: ModuleCardLink[];
  /** 開得了、但卡片上沒列出來的子頁數(進入口頁就看得到) */
  moreLinks: number;
  /** 掛哪一個待辦數字(數字本身由 layout 提供,這裡只決定掛不掛、叫什麼) */
  badge?: { source: CardBadgeSource; label: string };
};

export type ModuleCardGroup = { zone: ModuleZone; label: string; cards: ModuleCardModel[] };

export type ModuleCards = {
  /** 可以用的,依分區 */
  groups: ModuleCardGroup[];
  /** 未開通的 */
  locked: ModuleCardModel[];
  /** 可以用的卡片總數 */
  openCount: number;
};

export type ModuleCardsInput = {
  role: string | null | undefined;
  /** 這個人的有效權限(lib/perms 的 effectivePerms / getPerms) */
  perms: PermSet;
  /** 在系統管理者名單上(環境變數) */
  systemAdmin: boolean;
  /** 現場人員正在當請假代理人(那段期間進得了施工日誌) */
  proxyActive: boolean;
  /** 打卡功能開著沒(lib/attendance/settings.ts);沒給 = 開 */
  punchOn?: boolean;
};

/** 打卡功能關掉時不列出來的子頁 */
const PUNCH_ONLY_PAGES: ReadonlySet<string> = new Set(["/reports/today-attendance", "/reports/work-hours"]);

/** 分區的顯示順序 */
export const ZONE_ORDER: readonly ModuleZone[] = [
  "ai",
  "field",
  "office",
  "hr",
  "finance",
  "personal",
  "system",
];

/**
 * 卡片上最多列幾個子頁,其餘算進「＋N」(2026-12-09)。
 * 每張卡片一樣大,小連結只有一排的位置 — 兩個是手機單欄也放得下的數量。
 * 沒列出來的從功能的主頁進去。
 */
export const MAX_CARD_LINKS = 2;

/** 請假代理期間多開的功能(跟導覽列的「代理日誌」同一件事) */
const LEAVE_PROXY_MODULE = "logs";

function asRole(role: string | null | undefined): UserRole | null {
  return (ALL_ROLES as readonly string[]).includes(role ?? "") ? (role as UserRole) : null;
}

function badgeFor(moduleKey: string, role: UserRole): ModuleCardModel["badge"] {
  if (moduleKey === "approvals") {
    // 只有有自己關卡的角色才有待辦數字(審閱人的加簽不算待辦)
    const stage = STAGE_FOR_ROLE[role];
    if (stage === "audit") return { source: "approvals", label: "待審核" };
    if (stage === "approve") return { source: "approvals", label: "待核定" };
    return undefined;
  }
  if (moduleKey === "leaves") return { source: "leaves", label: "待簽" };
  if (moduleKey === "overtime") return { source: "overtime", label: "待簽" };
  if (moduleKey === "requests") return { source: "requests", label: "待處理" };
  if (moduleKey === "onboarding") return { source: "onboarding", label: "待處理" };
  if (moduleKey === "leaving") return { source: "leaving", label: "待簽收" };
  if (moduleKey === "certs") return { source: "certs", label: "待處理" };
  if (moduleKey === "day-check") return { source: "dayCheck", label: "待確認" };
  if (moduleKey === "messages") return { source: "messages", label: "未讀" };
  return undefined;
}

/** 這一頁在導覽列上的那一格 */
function slotOf(path: string) {
  return Object.values(ZONE_PAGES)
    .flat()
    .find((s) => s.path === path);
}

/** 導覽列有分組的分區:照那邊的順序排、帶上組名;不到兩組就不分(跟左側選單同一條規則) */
function arrange(zone: ModuleZone, cards: ModuleCardModel[]): ModuleCardModel[] {
  const slots = ZONE_PAGES[zone as NavZoneKey] ?? [];
  if (!slots.some((s) => s.group)) return cards;
  const at = (c: ModuleCardModel) => {
    const i = slots.findIndex((s) => s.path === c.href);
    return i < 0 ? slots.length : i;
  };
  const sorted = [...cards].sort((a, b) => at(a) - at(b));
  const groupOf = (c: ModuleCardModel) => slots[at(c)]?.group;
  if (new Set(sorted.map(groupOf).filter(Boolean)).size < 2) return sorted;
  return sorted.map((c) => (groupOf(c) ? { ...c, group: groupOf(c) } : c));
}

export function buildModuleCards(input: ModuleCardsInput): ModuleCards {
  const role = asRole(input.role);

  const punchOff = input.punchOn === false;

  const opens = (page: ResolvedPage): boolean => {
    if (punchOff && PUNCH_ONLY_PAGES.has(page.path)) return false;
    if (!hasPagePerm(page, input.perms)) return false;
    return role !== null && pageOpens(page, { role, perms: input.perms, systemAdmin: input.systemAdmin });
  };

  const open: ModuleCardModel[] = [];
  const locked: ModuleCardModel[] = [];

  for (const m of MODULES) {
    // 薪資單收在「我的資料」裡,不用再一張卡片
    if (m.key === "payslip" && input.perms.has(modPerm("me"))) continue;
    const pages = ALL_PAGES.filter((p) => p.module === m);
    const entry = pages.find((p) => p.path === m.path)!;
    const subs = pages.filter((p) => p !== entry && !p.dynamic && !p.unlisted && opens(p));
    const viaProxy =
      input.proxyActive && role === "field_assistant" && m.key === LEAVE_PROXY_MODULE;

    // 只開通其中幾頁的人(會計、協理的總表與職等)也是一頁一張
    if (m.cardPerPage && (opens(entry) || subs.length > 0)) {
      for (const p of subs) {
        const def = m.pages?.find((x) => x.path === p.path);
        open.push({
          key: `${m.key}:${p.path}`,
          title: slotOf(p.path)?.label ?? p.title,
          desc: def?.desc ?? m.desc,
          icon: def?.icon ?? m.icon,
          zone: m.zone,
          locked: false,
          href: p.path,
          links: [],
          moreLinks: 0,
          ...(p.path === "/staff/grades" ? { badge: { source: "grades" as const, label: "待核定" } } : {}),
        });
      }
      continue;
    }

    if (opens(entry) || viaProxy) {
      const text =
        punchOff && m.key === "attendance"
          ? { title: "我的班表", desc: "看自己這週的班表，標哪幾天要排休。" }
          : { title: m.title, desc: m.desc };
      open.push(card(m, { ...text, href: m.path, subs, role }));
      continue;
    }

    if (subs.length > 0) {
      // 沒有這個功能,但有它底下的某一頁 → 卡片就是那一頁
      const [first, ...rest] = subs;
      const action = first.perm === modPerm(m.key) ? undefined : permDef(first.perm);
      open.push(
        card(m, {
          title: action?.label ?? first.title,
          desc: action?.desc ?? m.desc,
          href: first.path,
          subs: rest,
          role: null,
        }),
      );
      continue;
    }

    // 跟系統管理者名單有關的(系統監控、管理員後台)、選單上不公開的:沒有的人不顯示
    if (m.systemAdmin || m.nav === false) continue;
    // 上鎖的卡片只給「可能會有」的人看:角色本來就有(被單獨關掉了),或可以單獨開給他
    const own = permDef(modPerm(m.key));
    if (own?.wired && !(role !== null && (own.roles.includes(role) || own.grant?.to.includes(role)))) continue;
    if (m.lockedFor && !(role !== null && m.lockedFor.includes(role))) continue;
    locked.push({
      key: m.key,
      title: m.title,
      desc: m.desc,
      icon: m.icon,
      zone: m.zone,
      locked: true,
      href: null,
      links: [],
      moreLinks: 0,
    });
  }

  const groups: ModuleCardGroup[] = [];
  for (const zone of ZONE_ORDER) {
    const cards = open.filter((c) => c.zone === zone);
    if (cards.length > 0) groups.push({ zone, label: ZONE_LABEL[zone], cards: arrange(zone, cards) });
  }
  return { groups, locked, openCount: open.length };
}

/**
 * 小連結上的字:頁面名稱最後面如果就是功能的名稱,在那張卡片裡不用再講一次 —
 * 「報表」卡片裡的「工項累計報表」寫「工項累計」。剩下不到三個字的不縮(「寫施工日誌」不會變成「寫」)。
 * 小連結只有一排的位置,字短一點才放得下兩個。
 */
function linkTitle(page: ResolvedPage): string {
  const suffix = page.module.title;
  if (!page.title.endsWith(suffix)) return page.title;
  const rest = page.title.slice(0, -suffix.length);
  return [...rest].length >= 3 ? rest : page.title;
}

function card(
  m: ModuleDef,
  c: {
    title: string;
    desc: string;
    href: string;
    subs: readonly ResolvedPage[];
    /** 給了角色才掛待辦數字(只有整個功能都能用的卡片才掛) */
    role: UserRole | null;
  },
): ModuleCardModel {
  // 位置只有兩個:要個人開通才有的頁(目前是薪資金額那兩頁)排前面 —
  // 那是這個人跟同角色的其他人不一樣的地方;其餘照清單順序
  const ordered = [
    ...c.subs.filter((p) => permDef(p.perm)?.wired),
    ...c.subs.filter((p) => !permDef(p.perm)?.wired),
  ];
  const shown = ordered.slice(0, MAX_CARD_LINKS);
  const model: ModuleCardModel = {
    key: m.key,
    title: c.title,
    desc: c.desc,
    icon: m.icon,
    zone: m.zone,
    locked: false,
    href: c.href,
    links: shown.map((p) => ({ href: p.path, title: linkTitle(p) })),
    moreLinks: c.subs.length - shown.length,
  };
  const badge = c.role ? badgeFor(m.key, c.role) : undefined;
  if (badge) model.badge = badge;
  return model;
}
