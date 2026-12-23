"use client";

import { createContext, useContext, useEffect, useState, useTransition } from "react";
import Link from "next/link";
import { toast } from "sonner";
import {
  Crown,
  ClipboardList,
  HardHat,
  UserCog,
  Users,
  Plus,
  Pencil,
  KeyRound,
  Power,
  Check,
  ChevronDown,
  ChevronRight,
  LayoutGrid,
  Rows3,
  Bell,
  FileSearch,
  ShieldCheck,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { NextStepHint } from "@/components/next-step-hint";
import type { UserRole } from "@/lib/types";
import {
  createStaffAction,
  updateStaffAction,
  resetPasswordAction,
  toggleActiveAction,
  setNotificationPrefsAction,
} from "./actions";
import {
  NOTIFICATION_CATEGORIES,
  ROLE_RECOMMENDED_PREFS,
  resolvePrefs,
  type NotificationCategory,
} from "@/lib/notifications/prefs";
import {
  canAssignRole,
  canChangeRole,
  canResetPassword,
  canToggleActive,
  type StaffManager as StaffViewer,
} from "@/lib/staff/manage-rules";
import type { StaffActionResult } from "./types";
import type { StaffRow } from "./page";
import { linkEmployeeAction } from "../staff/actions";
import { joinsEmployeesByDefault, type LinkOption } from "@/lib/staff/employees";
import { links } from "@/lib/links";
import { Modal } from "@/components/payroll/modal";
import { BRAND } from "@/lib/brand-colors";

type RoleMeta = {
  key: UserRole;
  label: string;
  shortLabel: string;
  icon: React.ComponentType<{ className?: string }>;
  tint: string;       // 卡片邊框 + icon 底色
  permission: string; // 一句話寫權限
  level: number;      // 1 = 最高
};

const ROLES: RoleMeta[] = [
  {
    key: "owner",
    label: "核定人",
    shortLabel: "核定人",
    icon: Crown,
    tint: BRAND.deepCopper,
    permission: "工作日誌填表、現場回報、最終核定、全公司可見、管理人員",
    level: 1,
  },
  {
    key: "office_staff",
    label: "辦公室助理",
    shortLabel: "助理",
    icon: ClipboardList,
    tint: BRAND.info,
    permission: "開案、匯入工項、審核工作日誌、管理人員",
    level: 2,
  },
  {
    key: "reviewer",
    label: "審閱人",
    shortLabel: "審閱",
    icon: FileSearch,
    tint: BRAND.slate,
    permission: "辦公室審核通過後可加簽日誌（不影響流程、簽名不進 PDF）、日誌與案件唯讀",
    level: 3,
  },
  {
    key: "site_supervisor",
    label: "工地主任",
    shortLabel: "主任",
    icon: HardHat,
    tint: BRAND.success,
    permission: "工作日誌填表、現場回報",
    level: 4,
  },
  {
    key: "field_assistant",
    label: "現場人員",
    shortLabel: "現場",
    icon: UserCog,
    tint: BRAND.muted,
    permission: "僅能新增現場回報",
    level: 5,
  },
];

const ROLE_BY_KEY = new Map(ROLES.map((r) => [r.key, r]));

/**
 * 正在看這一頁的人(角色、有沒有薪資權限、看不看得到權限頁)。按鈕要不要出現照 lib/staff/manage-rules.ts:
 * 不能動權限比自己大的帳號。真正的防線在 server action,這裡只是不讓人按了才被擋。
 */
const ViewerContext = createContext<StaffViewer & { canSeePerms: boolean }>({
  role: "",
  hasPayroll: false,
  canSeePerms: false,
});

function useStaffButtons(staff: StaffRow, isSelf: boolean) {
  const viewer = useContext(ViewerContext);
  const target = { role: staff.role as string, canManagePayroll: staff.can_manage_payroll };
  const canManage = viewer.role === "owner" || viewer.role === "office_staff";
  return {
    canReset: canManage && canResetPassword(viewer, target, isSelf),
    canToggle: canManage && canToggleActive(viewer.role, target.role),
    canSeePerms: viewer.canSeePerms,
  };
}

/** 最後登入時間 → 給人看的相對標籤。詳細逐筆紀錄在 /reports/logins。 */
function lastLoginLabel(iso: string | null): string {
  if (!iso) return "還沒登入過";
  const then = new Date(iso).getTime();
  if (Number.isNaN(then)) return "—";
  const days = Math.floor((Date.now() - then) / (24 * 60 * 60 * 1000));
  if (days <= 0) return "今天";
  if (days === 1) return "昨天";
  if (days < 30) return `${days} 天前`;
  return new Date(iso).toLocaleDateString("zh-TW", {
    timeZone: "Asia/Taipei",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  });
}

type ModalMode =
  | { kind: "create"; forEmployee: string | null }
  | { kind: "edit"; staff: StaffRow }
  | { kind: "reset"; staff: StaffRow }
  | { kind: "notify"; staff: StaffRow }
  | null;

type ViewMode = "card" | "table";

export function AccountManager({
  currentUserId,
  currentUserRole,
  staffByRole,
  payrollAccess,
  canSeePerms,
  freeEmployees,
  newFor,
  initialNever,
}: {
  currentUserId: string;
  currentUserRole: UserRole;
  staffByRole: Record<UserRole, StaffRow[]>;
  /** 看得到薪資金額(owner 或被授權的助理)— 決定能不能重設同樣有薪資權限的人的密碼 */
  payrollAccess: boolean;
  /** 打得開每個人的權限頁(核定人與系統管理者) */
  canSeePerms: boolean;
  /** 還沒有帳號的在職員工 */
  freeEmployees: LinkOption[];
  /** 從人員管理按「開帳號」過來的那位員工 */
  newFor: string | null;
  /** 打開就先篩「還沒登入過」(?show=never) */
  initialNever: boolean;
}) {
  // 系統管理者不是核定人 / 助理時看得到名單,但不能改
  const canManage = currentUserRole === "owner" || currentUserRole === "office_staff";
  const [modal, setModal] = useState<ModalMode>(newFor && canManage ? { kind: "create", forEmployee: newFor } : null);
  const [hierarchyOpen, setHierarchyOpen] = useState(false);
  const [viewMode, setViewMode] = useState<ViewMode>("table");
  const [disabledOpen, setDisabledOpen] = useState(false);
  // 辦公室助理視角:三家公司加起來幾十人，沒搜尋只能滾。
  // 支援姓名 / 帳號 / 電話模糊搜尋。
  const [onlyNever, setOnlyNever] = useState(initialNever);
  const [searchQuery, setSearchQuery] = useState<string>("");

  const activeCount = Object.values(staffByRole).flat().filter((s) => s.is_active).length;
  const q = searchQuery.trim().toLowerCase();
  const matchSearch = (s: StaffRow) => {
    if (!q) return true;
    const hay = [s.full_name, s.username, s.email, s.phone]
      .filter(Boolean)
      .join(" ")
      .toLowerCase();
    return hay.includes(q);
  };
  const filteredStaffByRole = Object.fromEntries(
    (Object.entries(staffByRole) as [UserRole, StaffRow[]][]).map(
      ([k, list]) => [k, (list ?? []).filter((s) => matchSearch(s))],
    ),
  ) as Record<UserRole, StaffRow[]>;

  // 攤平所有人員，依角色階層排序；已停用的另外放一組，不混在名單裡
  const allStaff = ROLES.flatMap((r) => filteredStaffByRole[r.key] ?? []);
  const neverIn = (s: StaffRow) => s.is_active && !s.last_sign_in_at;
  const neverCount = Object.values(staffByRole).flat().filter(neverIn).length;
  const activeList = allStaff.filter((s) => s.is_active && (!onlyNever || neverIn(s)));
  const disabledList = allStaff.filter((s) => !s.is_active);
  // 搜尋時自動打開，才看得到停用的帳號有沒有符合
  const showDisabled = disabledOpen || q !== "";

  return (
    <div>
      {/* Header */}
      <div className="mb-6 flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="text-2xl font-semibold text-primary md:text-3xl">
            帳號管理
          </h1>
          <p className="mt-1.5 text-base text-muted-foreground">
            登入用的帳號，使用中 {activeCount} 個。
          </p>
        </div>
        {canManage && (
          <div className="flex flex-wrap gap-3">
            <Button size="lg" onClick={() => setModal({ kind: "create", forEmployee: null })}>
              <Plus className="size-4" /> 新增帳號
            </Button>
            <Button asChild size="lg" variant="outline">
              <Link href="/accounts/bulk">
                <Users className="size-4" /> 一次建多人
              </Link>
            </Button>
          </div>
        )}
      </div>

      <div className="mb-4">
        <NextStepHint tone="muted">
          停用只是不能登入，簽核紀錄、出勤與薪資都不受影響；員工離職請到「人事 → 人員管理」設定。
        </NextStepHint>
      </div>

      {/* 搜尋：姓名 / 帳號 / 電話 — 三家公司幾十人時用得到 */}
      <div className="mb-3 rounded-lg border border-border bg-card px-4 py-2.5">
        <label className="flex items-center gap-2">
          <span className="text-xs text-muted-foreground">搜尋</span>
          <input
            type="search"
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            placeholder="姓名、帳號或電話"
            className="h-10 flex-1 rounded-md border border-border bg-white px-3 text-sm outline-none focus-visible:border-accent focus-visible:ring-2 focus-visible:ring-accent/30"
          />
          {searchQuery && (
            <button
              type="button"
              onClick={() => setSearchQuery("")}
              className="rounded-md border border-border bg-white px-2.5 py-1 text-xs text-muted-foreground hover:border-accent hover:text-accent"
              aria-label="清除搜尋"
            >
              清除
            </button>
          )}
        </label>
        {q && (
          <p className="mt-1.5 text-xs text-muted-foreground">
            搜尋「{searchQuery}」找到 {allStaff.length} 人
          </p>
        )}
      </div>

      {/* 角色說明（可收合）:看得到「角色權限」頁的人在那裡看 */}
      {!canSeePerms && (
        <HierarchyOverview
          open={hierarchyOpen}
          onToggle={() => setHierarchyOpen((v) => !v)}
        />
      )}

      {/* 檢視模式切換 */}
      <div className="mt-6 flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
          <h2 className="text-base font-semibold text-primary">帳號名單</h2>
          {(neverCount > 0 || onlyNever) && (
            <button
              type="button"
              aria-pressed={onlyNever}
              onClick={() => setOnlyNever((v) => !v)}
              className={`inline-flex min-h-11 items-center rounded-md border px-3 text-sm ${
                onlyNever
                  ? "border-primary bg-primary text-primary-foreground"
                  : "border-border bg-white text-foreground hover:border-accent hover:text-accent"
              }`}
            >
              還沒登入過 {neverCount} 人
            </button>
          )}
        </div>
        <div className="inline-flex rounded-md border border-border bg-white p-0.5">
          <ViewModeButton
            active={viewMode === "table"}
            onClick={() => setViewMode("table")}
            icon={Rows3}
            label="表格"
          />
          <ViewModeButton
            active={viewMode === "card"}
            onClick={() => setViewMode("card")}
            icon={LayoutGrid}
            label="卡片"
          />
        </div>
      </div>

      {/* 名單 */}
      <ViewerContext.Provider value={{ role: currentUserRole, hasPayroll: payrollAccess, canSeePerms }}>
      <div className="mt-3">
        {viewMode === "table" ? (
          <StaffTable
            staff={activeList}
            emptyText={
              q ? "使用中的帳號裡沒有符合的人" : onlyNever ? "使用中的帳號都登入過了" : "還沒有任何帳號"
            }
            currentUserId={currentUserId}
            canManage={canManage}
            onEdit={(s) => setModal({ kind: "edit", staff: s })}
            onReset={(s) => setModal({ kind: "reset", staff: s })}
            onNotify={(s) => setModal({ kind: "notify", staff: s })}
          />
        ) : (
          <div className="space-y-6">
            {ROLES.map((role) => (
              <RoleSection
                key={role.key}
                role={role}
                staff={activeList.filter((s) => s.role === role.key)}
                currentUserId={currentUserId}
                currentUserRole={currentUserRole}
                onEdit={(s) => setModal({ kind: "edit", staff: s })}
                onReset={(s) => setModal({ kind: "reset", staff: s })}
                onNotify={(s) => setModal({ kind: "notify", staff: s })}
              />
            ))}
          </div>
        )}
      </div>

      {/* 已停用的帳號 */}
      {disabledList.length > 0 && (
        <section className="mt-8">
          <button
            type="button"
            aria-expanded={showDisabled}
            onClick={() => setDisabledOpen((v) => !v)}
            disabled={q !== ""}
            className="mb-3 inline-flex min-h-11 items-center gap-1.5 text-base font-semibold text-primary"
          >
            {showDisabled ? (
              <ChevronDown className="size-4 text-muted-foreground" />
            ) : (
              <ChevronRight className="size-4 text-muted-foreground" />
            )}
            已停用
            <span className="text-sm font-normal text-muted-foreground">{disabledList.length} 個帳號</span>
          </button>
          {showDisabled &&
            (viewMode === "table" ? (
              <StaffTable
                staff={disabledList}
                currentUserId={currentUserId}
                canManage={canManage}
                onEdit={(s) => setModal({ kind: "edit", staff: s })}
                onReset={(s) => setModal({ kind: "reset", staff: s })}
                onNotify={(s) => setModal({ kind: "notify", staff: s })}
              />
            ) : (
              <div className="grid grid-cols-1 gap-3 md:grid-cols-2 lg:grid-cols-3">
                {disabledList.map((s) => (
                  <StaffCard
                    key={s.id}
                    staff={s}
                    role={ROLE_BY_KEY.get(s.role as UserRole) ?? ROLES[ROLES.length - 1]}
                    isSelf={s.id === currentUserId}
                    canManage={canManage}
                    onEdit={() => setModal({ kind: "edit", staff: s })}
                    onReset={() => setModal({ kind: "reset", staff: s })}
                    onNotify={() => setModal({ kind: "notify", staff: s })}
                  />
                ))}
              </div>
            ))}
        </section>
      )}
      </ViewerContext.Provider>

      {/* Modal */}
      {modal?.kind === "create" && (
        <CreateModal
          currentUserRole={currentUserRole}
          freeEmployees={freeEmployees}
          forEmployee={modal.forEmployee}
          onClose={() => setModal(null)}
        />
      )}
      {modal?.kind === "edit" && (
        <EditModal
          staff={modal.staff}
          currentUserRole={currentUserRole}
          freeEmployees={freeEmployees}
          onClose={() => setModal(null)}
        />
      )}
      {modal?.kind === "reset" && (
        <ResetModal staff={modal.staff} onClose={() => setModal(null)} />
      )}
      {modal?.kind === "notify" && (
        <NotifyModal staff={modal.staff} onClose={() => setModal(null)} />
      )}
    </div>
  );
}

function ViewModeButton({
  active,
  onClick,
  icon: Icon,
  label,
}: {
  active: boolean;
  onClick: () => void;
  icon: React.ComponentType<{ className?: string }>;
  label: string;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      className={`inline-flex items-center gap-1.5 rounded px-3 py-1 text-sm transition-colors ${
        active
          ? "bg-background text-primary"
          : "text-muted-foreground hover:text-primary"
      }`}
    >
      <Icon className="size-3.5" />
      {label}
    </button>
  );
}

/* ------------------------------------------------------------------ */
/* 階層概覽（金字塔）                                                  */
/* ------------------------------------------------------------------ */

function HierarchyOverview({
  open,
  onToggle,
}: {
  open: boolean;
  onToggle: () => void;
}) {
  return (
    <div className="rounded-lg border border-border bg-card">
      <button
        type="button"
        onClick={onToggle}
        className="flex w-full items-center justify-between gap-3 px-4 py-3 text-left transition-colors hover:bg-background/40"
      >
        <div className="flex items-center gap-2">
          {open ? (
            <ChevronDown className="size-4 text-muted-foreground" />
          ) : (
            <ChevronRight className="size-4 text-muted-foreground" />
          )}
          <span className="text-sm font-semibold text-primary">權限階層</span>
          {/* 收合時顯示緊湊角色徽章 */}
          {!open && (
            <div className="ml-2 hidden items-center gap-1.5 sm:flex">
              {ROLES.map((r) => {
                const Icon = r.icon;
                return (
                  <span
                    key={r.key}
                    className="inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-xs"
                    style={{
                      backgroundColor: `${r.tint}1A`,
                      color: r.tint,
                    }}
                  >
                    <Icon className="size-3" />
                    L{r.level}．{r.shortLabel}
                  </span>
                );
              })}
            </div>
          )}
        </div>
        <span className="text-xs text-muted-foreground">
          {open ? "點此收合" : "點此展開查看每個角色的權限"}
        </span>
      </button>

      {open && (
        <div className="border-t border-border px-6 py-5 md:px-8 md:py-6">
          <div className="space-y-3">
            {ROLES.map((role, idx) => {
              const Icon = role.icon;
              const indent = `${idx * 1.25}rem`;
              return (
                <div
                  key={role.key}
                  className="flex items-stretch gap-3"
                  style={{ paddingLeft: indent }}
                >
                  {idx > 0 && (
                    <div
                      className="flex shrink-0 flex-col items-center"
                      style={{ width: "1rem" }}
                    >
                      <div className="h-full w-px bg-border" />
                    </div>
                  )}
                  <div
                    className="flex flex-1 items-center gap-4 rounded-md border bg-white px-4 py-3"
                    style={{ borderColor: `${role.tint}33` }}
                  >
                    <div
                      className="flex size-10 shrink-0 items-center justify-center rounded-md text-white"
                      style={{ backgroundColor: role.tint }}
                    >
                      <Icon className="size-5" />
                    </div>
                    <div className="flex-1 min-w-0">
                      <div className="flex flex-wrap items-baseline gap-2">
                        <span className="text-base font-semibold text-primary">
                          L{role.level}．{role.label}
                        </span>
                        <span className="text-xs text-muted-foreground">
                          （{role.key}）
                        </span>
                      </div>
                      <p className="mt-0.5 text-sm text-muted-foreground">
                        {role.permission}
                      </p>
                    </div>
                  </div>
                </div>
              );
            })}
          </div>

          <div className="mt-5 rounded-md border border-dashed border-border bg-background/60 px-4 py-3 text-sm text-muted-foreground">
            <span className="font-medium text-foreground">流程：</span>
            現場回報（現場人員／工地主任／核定人，前置）→ 工作日誌填表（工地主任／核定人）→ 審核（辦公室助理）→ 核定（核定人）
          </div>
        </div>
      )}
    </div>
  );
}

/* ------------------------------------------------------------------ */
/* 表格檢視                                                            */
/* ------------------------------------------------------------------ */

function StaffTable({
  staff,
  emptyText = "還沒有任何帳號",
  currentUserId,
  canManage,
  onEdit,
  onReset,
  onNotify,
}: {
  staff: StaffRow[];
  emptyText?: string;
  currentUserId: string;
  canManage: boolean;
  onEdit: (s: StaffRow) => void;
  onReset: (s: StaffRow) => void;
  onNotify: (s: StaffRow) => void;
}) {
  const { canSeePerms } = useContext(ViewerContext);
  if (staff.length === 0) {
    return (
      <div className="rounded-lg border border-dashed border-border bg-card px-6 py-10 text-center text-sm text-muted-foreground">
        {emptyText}
      </div>
    );
  }

  return (
    <div className="overflow-hidden rounded-lg border border-border bg-card">
      <div className="overflow-x-auto">
        {/* 整張表不換行：欄位寬度不夠時整張表橫向捲動，不要把「改密碼」拆成兩行 */}
        <table className="w-full whitespace-nowrap text-sm">
          <thead className="bg-background/60 text-left text-xs uppercase tracking-wider text-muted-foreground">
            <tr>
              <th className="px-3 py-3 font-medium">姓名</th>
              <th className="px-3 py-3 font-medium">帳號／電話</th>
              <th className="px-3 py-3 font-medium">角色</th>
              <th className="px-3 py-3 font-medium">LINE</th>
              <th className="px-3 py-3 font-medium">員工資料</th>
              <th className="px-3 py-3 font-medium">最後登入</th>
              {(canManage || canSeePerms) && (
                <th className="border-border bg-surface px-3 py-3 text-right font-medium md:sticky md:right-0 md:border-l">
                  操作
                </th>
              )}
            </tr>
          </thead>
          <tbody className="divide-y divide-divider">
            {staff.map((s) => (
              <StaffTableRow
                key={s.id}
                staff={s}
                isSelf={s.id === currentUserId}
                canManage={canManage}
                onEdit={() => onEdit(s)}
                onReset={() => onReset(s)}
                onNotify={() => onNotify(s)}
              />
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}

function StaffTableRow({
  staff,
  isSelf,
  canManage,
  onEdit,
  onReset,
  onNotify,
}: {
  staff: StaffRow;
  isSelf: boolean;
  canManage: boolean;
  onEdit: () => void;
  onReset: () => void;
  onNotify: () => void;
}) {
  const role = ROLE_BY_KEY.get(staff.role as UserRole);
  const Icon = role?.icon ?? UserCog;
  const [isPending, startTransition] = useTransition();
  const { canReset, canToggle, canSeePerms } = useStaffButtons(staff, isSelf);
  const [confirmingToggle, setConfirmingToggle] = useState(false);

  function performToggle() {
    const next = !staff.is_active;
    setConfirmingToggle(false);
    startTransition(async () => {
      const fd = new FormData();
      fd.set("user_id", staff.id);
      fd.set("next", String(next));
      const res = await toggleActiveAction(fd);
      if (!res.ok) toast.error(res.error ?? "操作失敗");
      else toast.success(next ? "已啟用" : "已停用");
    });
  }

  return (
    <tr
      className={`group transition-colors hover:bg-background/40 ${
        // 操作欄蓋在別的欄位上面,不能半透明,所以只淡化其他格
        staff.is_active ? "" : "[&>td:not(:last-child)]:opacity-60"
      }`}
    >
      <td className="px-3 py-3">
        <div className="flex items-center gap-2">
          <span className="font-medium text-primary">{staff.full_name}</span>
          {isSelf && (
            <span className="rounded-full border border-accent/40 bg-background px-1.5 py-0 text-xs text-accent">
              你
            </span>
          )}
          {!staff.last_sign_in_at && (
            <span className="rounded-full border border-warning-line bg-warning-soft px-2 py-0.5 text-xs text-foreground">
              還沒登入過
            </span>
          )}
        </div>
      </td>
      <td className="px-3 py-3 text-muted-foreground">
        <div className="font-mono">{staff.username ?? staff.email ?? "—"}</div>
        {staff.phone && <div className="mt-0.5 text-xs">{staff.phone}</div>}
      </td>
      <td className="px-3 py-3">
        <span
          className="inline-flex items-center gap-1.5 rounded-full px-2 py-0.5 text-xs"
          style={{
            backgroundColor: role ? `${role.tint}1A` : BRAND.border,
            color: role?.tint ?? BRAND.ink,
          }}
        >
          <Icon className="size-3" />
          L{role?.level ?? "-"}．{role?.label ?? staff.role}
        </span>
        {staff.adjusted && <div className="mt-1 text-xs text-accent">{staff.adjusted}</div>}
      </td>
      <td className="px-3 py-3">
        {staff.line_bound ? (
          <span className="inline-flex rounded-full border border-success-line bg-success-soft px-2 py-0.5 text-xs text-success">
            已綁定
          </span>
        ) : (
          <span className="text-xs text-muted-foreground">未綁定</span>
        )}
      </td>
      <td className="px-3 py-3 text-muted-foreground">
        {staff.employee_name ? "已連結" : <span className="text-xs">沒有</span>}
      </td>
      <td className="whitespace-nowrap px-3 py-3 text-muted-foreground">
        {lastLoginLabel(staff.last_sign_in_at)}
      </td>
      {(canManage || canSeePerms) && (
        // 操作欄固定在右邊:表格比畫面寬的時候,按鈕不會被切掉(手機照舊左右滑)
        <td className="border-border bg-card px-3 py-3 group-hover:bg-background md:sticky md:right-0 md:border-l">
          <div className="flex items-center justify-end gap-1 md:max-xl:ml-auto md:max-xl:w-[13rem] md:max-xl:flex-wrap md:max-xl:justify-start">
            {canManage && (
              <button
                type="button"
                onClick={onEdit}
                title="編輯"
                className="inline-flex items-center gap-1 rounded-md border border-border bg-white px-2 py-1 text-xs text-foreground transition-colors hover:border-accent hover:text-accent"
              >
                <Pencil className="size-3" />
                編輯
              </button>
            )}
            {canSeePerms && (
              <Link
                href={links.adminPerson(staff.id)}
                title="能用哪些功能"
                className="inline-flex items-center gap-1 rounded-md border border-border bg-white px-2 py-1 text-xs text-foreground transition-colors hover:border-accent hover:text-accent"
              >
                <ShieldCheck className="size-3" />
                權限
              </Link>
            )}
            {canReset && (
              <button
                type="button"
                onClick={onReset}
                title="改密碼"
                className="inline-flex items-center gap-1 rounded-md border border-border bg-white px-2 py-1 text-xs text-foreground transition-colors hover:border-accent hover:text-accent"
              >
                <KeyRound className="size-3" />
                改密碼
              </button>
            )}
            {canManage && (
              <button
                type="button"
                onClick={onNotify}
                title="LINE 通知設定"
                className="inline-flex items-center gap-1 rounded-md border border-border bg-white px-2 py-1 text-xs text-foreground transition-colors hover:border-accent hover:text-accent"
              >
                <Bell className="size-3" />
                通知
              </button>
            )}
            {!isSelf && canToggle && (
              <button
                type="button"
                onClick={() => setConfirmingToggle(true)}
                disabled={isPending}
                title={staff.is_active ? "停用" : "啟用"}
                className={`inline-flex items-center gap-1 rounded-md border px-2 py-1 text-xs transition-colors disabled:opacity-50 ${
                  staff.is_active
                    ? "border-danger-line bg-white text-destructive hover:bg-danger-soft"
                    : "border-success-line bg-white text-success hover:bg-success-soft"
                }`}
              >
                <Power className="size-3" />
                {isPending ? "更新中…" : staff.is_active ? "停用" : "啟用"}
              </button>
            )}
          </div>
          {confirmingToggle && (
            <ConfirmDialog
              title={staff.is_active ? "停用帳號" : "啟用帳號"}
              message={
                staff.is_active
                  ? `要停用「${staff.full_name}」的帳號嗎？停用後無法登入，簽核紀錄、出勤與薪資不受影響。`
                  : `要重新啟用「${staff.full_name}」的帳號嗎？啟用後可以重新登入。`
              }
              confirmText={staff.is_active ? "停用" : "啟用"}
              danger={staff.is_active}
              onConfirm={performToggle}
              onCancel={() => setConfirmingToggle(false)}
            />
          )}
        </td>
      )}
    </tr>
  );
}

/* ------------------------------------------------------------------ */
/* 角色名單區塊                                                        */
/* ------------------------------------------------------------------ */

function RoleSection({
  role,
  staff,
  currentUserId,
  currentUserRole,
  onEdit,
  onReset,
  onNotify,
}: {
  role: RoleMeta;
  staff: StaffRow[];
  currentUserId: string;
  currentUserRole: UserRole;
  onEdit: (s: StaffRow) => void;
  onReset: (s: StaffRow) => void;
  onNotify: (s: StaffRow) => void;
}) {
  const Icon = role.icon;
  return (
    <section>
      <div className="mb-3 flex items-center gap-3">
        <div
          className="flex size-8 items-center justify-center rounded-md text-white"
          style={{ backgroundColor: role.tint }}
        >
          <Icon className="size-4" />
        </div>
        <h3 className="text-base font-semibold text-primary">{role.label}</h3>
        <span className="text-sm text-muted-foreground">
          {staff.length} 人
        </span>
      </div>

      {staff.length === 0 ? (
        <div className="rounded-md border border-dashed border-border bg-card px-4 py-6 text-center text-sm text-muted-foreground">
          目前沒有「{role.label}」角色的帳號
        </div>
      ) : (
        <div className="grid grid-cols-1 gap-3 md:grid-cols-2 lg:grid-cols-3">
          {staff.map((s) => (
            <StaffCard
              key={s.id}
              staff={s}
              role={role}
              isSelf={s.id === currentUserId}
              canManage={
                currentUserRole === "owner" || currentUserRole === "office_staff"
              }
              onEdit={() => onEdit(s)}
              onReset={() => onReset(s)}
              onNotify={() => onNotify(s)}
            />
          ))}
        </div>
      )}
    </section>
  );
}

function StaffCard({
  staff,
  role,
  isSelf,
  canManage,
  onEdit,
  onReset,
  onNotify,
}: {
  staff: StaffRow;
  role: RoleMeta;
  isSelf: boolean;
  canManage: boolean;
  onEdit: () => void;
  onReset: () => void;
  onNotify: () => void;
}) {
  const [isPending, startTransition] = useTransition();
  const [confirmingToggle, setConfirmingToggle] = useState(false);
  const { canReset, canToggle, canSeePerms } = useStaffButtons(staff, isSelf);

  function performToggle() {
    const next = !staff.is_active;
    setConfirmingToggle(false);
    startTransition(async () => {
      const fd = new FormData();
      fd.set("user_id", staff.id);
      fd.set("next", String(next));
      const res = await toggleActiveAction(fd);
      if (!res.ok) toast.error(res.error ?? "操作失敗");
      else toast.success(next ? "已啟用" : "已停用");
    });
  }

  return (
    <div
      className={`flex flex-col rounded-lg border bg-card p-4 transition-colors ${
        staff.is_active ? "border-border" : "border-border opacity-60"
      }`}
    >
      <div className="flex items-start justify-between gap-2">
        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-2">
            <span className="truncate text-base font-semibold text-primary">
              {staff.full_name}
            </span>
            {isSelf && (
              <span className="shrink-0 rounded-full border border-accent/40 bg-background px-2 py-0.5 text-xs text-accent">
                你
              </span>
            )}
          </div>
          <div className="mt-1 truncate font-mono text-sm text-muted-foreground">
            {staff.username ?? staff.email ?? "（無帳號）"}
          </div>
          {staff.phone && (
            <div className="mt-0.5 text-sm text-muted-foreground">
              {staff.phone}
            </div>
          )}
          <div className="mt-0.5 text-sm text-muted-foreground">
            最後登入：{lastLoginLabel(staff.last_sign_in_at)}
          </div>
          <div className="mt-0.5 text-sm text-muted-foreground">
            LINE：{staff.line_bound ? "已綁定" : "未綁定"}
          </div>
          <div className="mt-0.5 text-sm text-muted-foreground">
            員工資料：{staff.employee_name ? "已連結" : "沒有"}
          </div>
        </div>
        <span
          className={`shrink-0 rounded-full border px-2 py-0.5 text-xs ${
            staff.is_active
              ? "border-success-line bg-success-soft text-success"
              : "border-border bg-muted text-muted-foreground"
          }`}
        >
          {staff.is_active ? "啟用中" : "已停用"}
        </span>
      </div>

      <div
        className="mt-3 inline-flex w-fit items-center gap-1.5 rounded-full px-2 py-0.5 text-xs"
        style={{
          backgroundColor: `${role.tint}1A`,
          color: role.tint,
        }}
      >
        L{role.level}．{role.label}
        {staff.adjusted && `・${staff.adjusted}`}
      </div>

      {canManage && (
        <div className="mt-4 flex flex-wrap items-center gap-2 border-t border-divider pt-3">
          <button
            type="button"
            onClick={onEdit}
            className="inline-flex items-center gap-1 rounded-md border border-border bg-white px-2.5 py-1 text-xs text-foreground transition-colors hover:border-accent hover:text-accent"
          >
            <Pencil className="size-3" /> 編輯
          </button>
          {canReset && (
            <button
              type="button"
              onClick={onReset}
              className="inline-flex items-center gap-1 rounded-md border border-border bg-white px-2.5 py-1 text-xs text-foreground transition-colors hover:border-accent hover:text-accent"
            >
              <KeyRound className="size-3" /> 改密碼
            </button>
          )}
          <button
            type="button"
            onClick={onNotify}
            className="inline-flex items-center gap-1 rounded-md border border-border bg-white px-2.5 py-1 text-xs text-foreground transition-colors hover:border-accent hover:text-accent"
          >
            <Bell className="size-3" /> 通知
          </button>
          {canSeePerms && (
            <Link
              href={links.adminPerson(staff.id)}
              className="inline-flex items-center gap-1 rounded-md border border-border bg-white px-2.5 py-1 text-xs text-foreground transition-colors hover:border-accent hover:text-accent"
            >
              <ShieldCheck className="size-3" /> 權限
            </Link>
          )}
          {!isSelf && canToggle && (
            <button
              type="button"
              onClick={() => setConfirmingToggle(true)}
              disabled={isPending}
              className={`ml-auto inline-flex items-center gap-1 rounded-md border px-2.5 py-1 text-xs transition-colors disabled:opacity-50 ${
                staff.is_active
                  ? "border-danger-line bg-white text-destructive hover:bg-danger-soft"
                  : "border-success-line bg-white text-success hover:bg-success-soft"
              }`}
            >
              <Power className="size-3" />
              {isPending ? "更新中…" : staff.is_active ? "停用" : "啟用"}
            </button>
          )}
        </div>
      )}
      {confirmingToggle && (
        <ConfirmDialog
          title={staff.is_active ? "停用帳號" : "啟用帳號"}
          message={
            staff.is_active
              ? `要停用「${staff.full_name}」的帳號嗎？停用後無法登入，簽核紀錄、出勤與薪資不受影響。`
              : `要重新啟用「${staff.full_name}」的帳號嗎？啟用後可以重新登入。`
          }
          confirmText={staff.is_active ? "停用" : "啟用"}
          danger={staff.is_active}
          onConfirm={performToggle}
          onCancel={() => setConfirmingToggle(false)}
        />
      )}
    </div>
  );
}

/* ------------------------------------------------------------------ */
/* Confirm dialog（取代 window.confirm）                                */
/* ------------------------------------------------------------------ */

function ConfirmDialog({
  title,
  message,
  confirmText,
  danger = false,
  onConfirm,
  onCancel,
}: {
  title: string;
  message: string;
  confirmText: string;
  danger?: boolean;
  onConfirm: () => void;
  onCancel: () => void;
}) {
  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4"
      onClick={onCancel}
      role="dialog"
      aria-modal="true"
    >
      <div
        className="w-full max-w-md rounded-lg border border-border bg-card shadow-lg"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="border-b border-border px-5 py-3">
          <h2 className="text-base font-semibold text-primary">{title}</h2>
        </div>
        <div className="px-5 py-4 text-sm leading-relaxed text-foreground">
          {message}
        </div>
        <div className="flex items-center justify-end gap-2 border-t border-border px-5 py-3">
          <Button
            type="button"
            variant="outline"
            onClick={onCancel}
            className="border-border"
          >
            取消
          </Button>
          <Button
            type="button"
            onClick={onConfirm}
            className={
              danger
                ? "bg-destructive text-white hover:bg-danger-strong"
                : "bg-primary text-primary-foreground hover:bg-primary/90"
            }
          >
            {confirmText}
          </Button>
        </div>
      </div>
    </div>
  );
}

/* ------------------------------------------------------------------ */
/* Modal 共用                                                          */
/* ------------------------------------------------------------------ */

function ModalShell(props: { title: string; onClose: () => void; children: React.ReactNode }) {
  return <Modal wide {...props} />;
}

function FieldError({ msg }: { msg?: string }) {
  if (!msg) return null;
  return <p className="mt-1 text-xs text-destructive">{msg}</p>;
}

function RoleSelector({
  value,
  onChange,
  isLocked,
}: {
  value: UserRole;
  onChange: (r: UserRole) => void;
  /** 這個角色這位管理者不能選(例:助理不能把人設成核定人) */
  isLocked?: (r: UserRole) => boolean;
}) {
  return (
    <div className="grid grid-cols-2 gap-2">
      {ROLES.map((r) => {
        const Icon = r.icon;
        const active = value === r.key;
        const locked = !active && (isLocked?.(r.key) ?? false);
        return (
          <button
            key={r.key}
            type="button"
            disabled={locked}
            title={locked ? "只有核定人可以設定" : undefined}
            onClick={() => onChange(r.key)}
            className={`flex items-center gap-2 rounded-md border p-3 text-left transition-colors disabled:cursor-not-allowed disabled:opacity-45 ${
              active
                ? "border-accent bg-background"
                : "border-border bg-white hover:border-accent/50"
            }`}
          >
            <div
              className="flex size-7 shrink-0 items-center justify-center rounded-md text-white"
              style={{ backgroundColor: r.tint }}
            >
              <Icon className="size-3.5" />
            </div>
            <div className="min-w-0 flex-1">
              <div className="flex items-center gap-1.5">
                <span className="text-sm font-medium text-foreground">
                  {r.label}
                </span>
                {active && <Check className="size-3.5 text-accent" />}
              </div>
              <div className="truncate text-xs text-muted-foreground">
                L{r.level}
              </div>
            </div>
          </button>
        );
      })}
    </div>
  );
}

/* ------------------------------------------------------------------ */
/* 新增帳號                                                            */
/* ------------------------------------------------------------------ */

const SELECT_CLASS =
  "mt-1 h-11 w-full rounded-md border border-border bg-white px-3 text-base outline-none focus-visible:border-accent focus-visible:ring-2 focus-visible:ring-accent/30 md:h-10 md:text-sm";

function CreateModal({
  currentUserRole,
  freeEmployees,
  forEmployee,
  onClose,
}: {
  currentUserRole: UserRole;
  freeEmployees: LinkOption[];
  forEmployee: string | null;
  onClose: () => void;
}) {
  const preset = freeEmployees.find((e) => e.id === forEmployee) ?? null;
  const [role, setRole] = useState<UserRole>((preset?.role as UserRole | undefined) ?? "site_supervisor");
  const [name, setName] = useState(preset?.name ?? "");
  const [phone, setPhone] = useState(preset?.phone ?? "");
  // null = 沒動過,跟著角色走:現場、主任、助理預設一起加進員工名冊,核定人與審閱人預設不加
  const [picked, setPicked] = useState<string | null>(preset?.id ?? null);
  const employee = picked ?? (joinsEmployeesByDefault(role) ? "new" : "none");

  function pickEmployee(value: string) {
    setPicked(value);
    const e = freeEmployees.find((x) => x.id === value);
    if (!e) return;
    setName(e.name);
    setPhone(e.phone ?? "");
    setRole(e.role as UserRole);
  }
  const [state, setState] = useState<StaffActionResult | undefined>(undefined);
  const [isPending, startTransition] = useTransition();

  useEffect(() => {
    if (state?.error) toast.error(state.error);
  }, [state]);

  function onSubmit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const fd = new FormData(e.currentTarget);
    fd.set("role", role);
    fd.set("employee", employee);
    startTransition(async () => {
      const res = await createStaffAction(undefined, fd);
      setState(res);
      if (res.ok) {
        toast.success("帳號已建立");
        onClose();
      }
    });
  }

  return (
    <ModalShell title="新增帳號" onClose={onClose}>
      <form onSubmit={onSubmit} className="space-y-4">
        <div>
          <Label htmlFor="employee">這個帳號是誰的</Label>
          <select
            id="employee"
            value={employee}
            onChange={(e) => pickEmployee(e.target.value)}
            className={SELECT_CLASS}
          >
            <option value="new">新員工（同時加進人員管理）</option>
            <option value="none">不是員工（只開帳號）</option>
            {freeEmployees.length > 0 && (
              <optgroup label="還沒有帳號的員工">
                {freeEmployees.map((e) => (
                  <option key={e.id} value={e.id}>
                    {e.name}（{e.hint}）
                  </option>
                ))}
              </optgroup>
            )}
          </select>
        </div>
        <div>
          <Label htmlFor="full_name">姓名</Label>
          <Input
            id="full_name"
            name="full_name"
            required
            maxLength={60}
            value={name}
            onChange={(e) => setName(e.target.value)}
          />
          <FieldError msg={state?.fieldErrors?.full_name?.[0]} />
        </div>
        <div>
          <Label htmlFor="username">帳號（用來登入）</Label>
          <Input
            id="username"
            name="username"
            type="text"
            autoComplete="username"
            autoCapitalize="none"
            autoCorrect="off"
            spellCheck={false}
            required
            minLength={2}
            maxLength={30}
            pattern="[a-z0-9]{2,30}"
            placeholder="小寫英文字母+數字，例：supervisor3"
          />
          <p className="mt-1 text-xs text-muted-foreground">
            僅小寫英文字母與數字，2-30 字。建立後不可變更。
          </p>
          <FieldError msg={state?.fieldErrors?.username?.[0]} />
        </div>
        <div>
          <Label htmlFor="password">初始密碼（至少 6 碼）</Label>
          <Input
            id="password"
            name="password"
            type="text"
            required
            minLength={6}
            placeholder="例：yumin1234"
          />
          <FieldError msg={state?.fieldErrors?.password?.[0]} />
        </div>
        <div>
          <Label htmlFor="phone">電話（選填）</Label>
          <Input id="phone" name="phone" value={phone} onChange={(e) => setPhone(e.target.value)} />
        </div>
        <div>
          <Label>角色</Label>
          <div className="mt-2">
            <RoleSelector
              value={role}
              onChange={setRole}
              isLocked={(r) => !canAssignRole(currentUserRole, r)}
            />
          </div>
          <p className="mt-2 text-xs text-muted-foreground">
            {ROLE_BY_KEY.get(role)?.permission}
          </p>
          {currentUserRole !== "owner" && (
            <p className="mt-1 text-xs text-muted-foreground">
              核定人的帳號要由核定人自己新增。
            </p>
          )}
        </div>
        <div className="flex items-center justify-end gap-2 pt-2">
          <Button type="button" variant="outline" onClick={onClose}>
            取消
          </Button>
          <Button type="submit" disabled={isPending}>
            {isPending ? "建立中…" : "建立帳號"}
          </Button>
        </div>
      </form>
    </ModalShell>
  );
}

/* ------------------------------------------------------------------ */
/* 編輯（姓名／角色／電話）                                            */
/* ------------------------------------------------------------------ */

function EditModal({
  staff,
  currentUserRole,
  freeEmployees,
  onClose,
}: {
  staff: StaffRow;
  currentUserRole: UserRole;
  freeEmployees: LinkOption[];
  onClose: () => void;
}) {
  const linked = staff.employee_name !== null;
  const [employee, setEmployee] = useState(linked ? staff.id : "");
  const [role, setRole] = useState<UserRole>(staff.role as UserRole);
  const [canManagePayroll, setCanManagePayroll] = useState<boolean>(
    staff.can_manage_payroll,
  );
  const [state, setState] = useState<StaffActionResult | undefined>(undefined);
  const [isPending, startTransition] = useTransition();

  // 「可處理薪資」只有老闆能設、只對助理有意義。表單只在這個情況下才送這個欄位
  // (migration-2.40 沒跑時欄位不存在,送了會整筆失敗)。
  const showPayrollAccess = currentUserRole === "owner" && role === "office_staff";

  useEffect(() => {
    if (state?.error) toast.error(state.error);
  }, [state]);

  function onSubmit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const fd = new FormData(e.currentTarget);
    fd.set("user_id", staff.id);
    fd.set("role", role);
    fd.delete("can_manage_payroll");
    if (showPayrollAccess || (currentUserRole === "owner" && staff.can_manage_payroll)) {
      // 助理改成別的角色時把旗標歸零(server 端也會)
      fd.set("can_manage_payroll", showPayrollAccess && canManagePayroll ? "true" : "false");
    }
    startTransition(async () => {
      const res = await updateStaffAction(undefined, fd);
      setState(res);
      if (res.ok && employee !== (linked ? staff.id : "")) {
        // 選了別的員工 = 連過去;改成「沒有」= 解除(出勤與薪資留在員工那邊)
        const link = await linkEmployeeAction(
          linked ? { employeeId: staff.id, accountId: null } : { employeeId: employee, accountId: staff.id },
        );
        if (!link.ok) {
          setEmployee(linked ? staff.id : "");
          toast.error(`其他欄位已儲存，但沒有${linked ? "解除連結" : "連結"}：${link.error}`);
          return;
        }
      }
      if (res.ok) {
        toast.success("已儲存");
        onClose();
      }
    });
  }

  return (
    <ModalShell title={`編輯：${staff.full_name}`} onClose={onClose}>
      <form onSubmit={onSubmit} className="space-y-4">
        <div className="rounded-md border border-border bg-background/40 px-3 py-2 text-sm text-muted-foreground">
          帳號：<span className="font-mono">{staff.username ?? staff.email ?? "—"}</span>
        </div>
        <div>
          <Label htmlFor="full_name">姓名</Label>
          <Input
            id="full_name"
            name="full_name"
            defaultValue={staff.full_name}
            required
            maxLength={60}
          />
          <FieldError msg={state?.fieldErrors?.full_name?.[0]} />
        </div>
        <div>
          <Label htmlFor="phone">電話</Label>
          <Input id="phone" name="phone" defaultValue={staff.phone ?? ""} />
        </div>
        <div>
          <Label htmlFor="employee">員工資料</Label>
          <select
            id="employee"
            value={employee}
            onChange={(e) => setEmployee(e.target.value)}
            className={SELECT_CLASS}
          >
            {linked && <option value={staff.id}>{staff.employee_name}</option>}
            <option value="">{linked ? "解除連結" : "沒有（這個帳號不是員工）"}</option>
            {!linked &&
              freeEmployees.map((e) => (
                <option key={e.id} value={e.id}>
                  {e.name}（{e.hint}）
                </option>
              ))}
          </select>
          {!linked && employee !== "" && (
            <p className="mt-1 text-xs text-muted-foreground">連結後，姓名會改成員工資料上的名字。</p>
          )}
        </div>
        <div>
          <Label>角色</Label>
          <div className="mt-2">
            <RoleSelector
              value={role}
              onChange={setRole}
              isLocked={(r) =>
                !canChangeRole(currentUserRole, staff.role as string, r)
              }
            />
          </div>
          <p className="mt-2 text-xs text-muted-foreground">
            {ROLE_BY_KEY.get(role)?.permission}
          </p>
          {currentUserRole !== "owner" && (
            <p className="mt-1 text-xs text-muted-foreground">
              {staff.role === "owner"
                ? "核定人的角色只有核定人可以改；姓名、電話可以照常修改。"
                : "要把人改成核定人，請核定人自己來設定。"}
            </p>
          )}
        </div>
        {showPayrollAccess && (
          <label className="flex cursor-pointer items-start gap-3 rounded-md border border-border bg-background/40 px-3 py-2.5">
            <input
              type="checkbox"
              checked={canManagePayroll}
              onChange={(e) => setCanManagePayroll(e.target.checked)}
              className="mt-0.5 size-5 shrink-0 accent-primary"
            />
            <span className="min-w-0">
              <span className="block text-sm font-medium text-foreground">可處理薪資</span>
              <span className="block text-xs text-muted-foreground">
                看得到每個人的薪資金額、可以設定薪制與做月結。薪資規則與假日行事曆不需要這個授權，助理本來就能改。
              </span>
            </span>
          </label>
        )}
        <div className="flex items-center justify-end gap-2 pt-2">
          <Button type="button" variant="outline" onClick={onClose}>
            取消
          </Button>
          <Button type="submit" disabled={isPending}>
            {isPending ? "儲存中…" : "儲存"}
          </Button>
        </div>
      </form>
    </ModalShell>
  );
}

/* ------------------------------------------------------------------ */
/* 改密碼                                                              */
/* ------------------------------------------------------------------ */

function ResetModal({
  staff,
  onClose,
}: {
  staff: StaffRow;
  onClose: () => void;
}) {
  const [state, setState] = useState<StaffActionResult | undefined>(undefined);
  const [isPending, startTransition] = useTransition();
  // 重設成功後在密碼欄旁邊 inline 顯示新密碼 + 複製按鈕(取代 alert())
  const [savedPassword, setSavedPassword] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    if (state?.error) toast.error(state.error);
  }, [state]);

  function onSubmit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const fd = new FormData(e.currentTarget);
    fd.set("user_id", staff.id);
    const pw = String(fd.get("password") ?? "");
    startTransition(async () => {
      const res = await resetPasswordAction(undefined, fd);
      setState(res);
      if (res.ok) {
        toast.success("密碼已重設");
        setSavedPassword(pw);
        setCopied(false);
      }
    });
  }

  async function copyPassword() {
    if (!savedPassword) return;
    try {
      await navigator.clipboard.writeText(savedPassword);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch {
      // 老瀏覽器:做選取 fallback,不報錯
      setCopied(false);
    }
  }

  return (
    <ModalShell title={`重設密碼：${staff.full_name}`} onClose={onClose}>
      <form onSubmit={onSubmit} className="space-y-4">
        <div className="rounded-md border border-border bg-background/40 px-3 py-2 text-sm text-muted-foreground">
          帳號：<span className="font-mono">{staff.username ?? staff.email ?? "—"}</span>
        </div>
        <div>
          <Label htmlFor="password">新密碼（至少 6 碼）</Label>
          <Input
            id="password"
            name="password"
            type="text"
            required
            minLength={6}
            disabled={!!savedPassword}
          />
          <FieldError msg={state?.fieldErrors?.password?.[0]} />
          {savedPassword && (
            <div className="mt-2 rounded-md border border-border border-l-4 border-l-success bg-card px-3 py-2.5 text-sm text-foreground">
              <div className="mb-1 font-medium">
                已重設「{staff.full_name}」的密碼，請當面或透過 LINE 告知本人。
              </div>
              <div className="flex items-center justify-between gap-2">
                <code className="break-all rounded border border-success-line bg-white px-2 py-1 font-mono text-sm text-foreground">
                  {savedPassword}
                </code>
                <button
                  type="button"
                  onClick={copyPassword}
                  className="inline-flex shrink-0 items-center rounded-md border border-border bg-white px-2.5 py-1 text-xs font-medium text-foreground transition-colors hover:border-accent hover:text-accent"
                >
                  {copied ? "已複製" : "複製"}
                </button>
              </div>
            </div>
          )}
        </div>
        <div className="flex items-center justify-end gap-2 pt-2">
          <Button type="button" variant="outline" onClick={onClose}>
            {savedPassword ? "關閉" : "取消"}
          </Button>
          {!savedPassword && (
            <Button type="submit" disabled={isPending}>
              {isPending ? "更新中…" : "重設密碼"}
            </Button>
          )}
        </div>
      </form>
    </ModalShell>
  );
}

/* ------------------------------------------------------------------ */
/* LINE 通知設定(分類開關;migration-2.28)                             */
/* ------------------------------------------------------------------ */

function NotifyModal({
  staff,
  onClose,
}: {
  staff: StaffRow;
  onClose: () => void;
}) {
  const role = staff.role as UserRole;
  // 初始值 = 生效值(明確設定 + 角色預設補洞);儲存時整組寫成明確值
  const [prefs, setPrefs] = useState<Record<NotificationCategory, boolean>>(
    () => resolvePrefs(staff.notification_prefs, role),
  );
  const [isPending, startTransition] = useTransition();

  const enabledCount = Object.values(prefs).filter(Boolean).length;

  function save() {
    startTransition(async () => {
      const res = await setNotificationPrefsAction({
        userId: staff.id,
        prefs,
      });
      if (res.ok) {
        toast.success(`已儲存「${staff.full_name}」的通知設定`);
        onClose();
      } else {
        toast.error(res.error ?? "儲存失敗");
      }
    });
  }

  return (
    <ModalShell title={`LINE 通知設定：${staff.full_name}`} onClose={onClose}>
      <div className="space-y-4">
        {staff.line_bound ? (
          <div className="rounded-md border border-border border-l-4 border-l-success bg-card px-3 py-2 text-sm text-foreground">
            已綁定 LINE — 勾選的通知會即時傳到本人的 LINE。
          </div>
        ) : (
          <div className="rounded-md border border-border border-l-4 border-l-warning bg-card px-3 py-2 text-sm text-foreground">
            還沒綁定 LINE — 設定會先保留，等本人到「我的帳號」完成綁定後生效。
          </div>
        )}

        <div className="divide-y divide-divider rounded-md border border-border bg-white">
          {NOTIFICATION_CATEGORIES.map((cat) => {
            const on = prefs[cat.key];
            return (
              <label
                key={cat.key}
                className="flex cursor-pointer items-center gap-3 px-4 py-3"
              >
                <input
                  type="checkbox"
                  checked={on}
                  onChange={(e) =>
                    setPrefs((prev) => ({
                      ...prev,
                      [cat.key]: e.target.checked,
                    }))
                  }
                  className="size-5 shrink-0 accent-primary"
                />
                <span className="min-w-0 flex-1">
                  <span className="block text-sm font-medium text-foreground">
                    {cat.label}
                  </span>
                  <span className="block text-xs text-muted-foreground">
                    {cat.description}
                  </span>
                </span>
              </label>
            );
          })}
        </div>

        <NextStepHint tone="muted">
          沒設定過的人走角色預設：核定人、助理只開職責相關項目；工地主任、現場人員全關（要收通知得在這裡開）。「套用建議值」會帶入這個角色最合理的組合。本人也可以在「我的帳號」暫停全部通知。
        </NextStepHint>

        <div className="flex items-center justify-between gap-2 pt-1">
          <span className="text-xs text-muted-foreground">
            已開啟 {enabledCount} / {NOTIFICATION_CATEGORIES.length} 類
          </span>
          <div className="flex items-center gap-2">
            <Button
              type="button"
              variant="outline"
              onClick={() =>
                setPrefs({ ...ROLE_RECOMMENDED_PREFS[role] })
              }
              className="border-border"
            >
              套用建議值
            </Button>
            <Button type="button" variant="outline" onClick={onClose}>
              取消
            </Button>
            <Button type="button" onClick={save} disabled={isPending}>
              {isPending ? "儲存中…" : "儲存"}
            </Button>
          </div>
        </div>
      </div>
    </ModalShell>
  );
}


