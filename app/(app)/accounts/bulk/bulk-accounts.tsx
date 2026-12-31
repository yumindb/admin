"use client";

import { useMemo, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import { Check, Copy, Plus, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import {
  BULK_CHUNK,
  BULK_MAX,
  assignUsernames,
  matchPerson,
  newPassword,
  parsePeople,
  type KnownAccount,
  type KnownEmployee,
  type Match,
  type PersonDraft,
} from "@/lib/staff/bulk";
import { isJobRole, type JobRole } from "@/lib/staff/employees";
import { createAccountsAction } from "../actions";

export type FreeEmployee = KnownEmployee & { role: string };

type Row = PersonDraft & {
  key: string;
  /** 使用者說跟系統裡同名的不是同一個人 */
  different: boolean;
  error: string | null;
};

type Made = {
  key: string;
  name: string;
  username: string;
  password: string;
  /** 沒收到伺服器的回覆,不知道有沒有建成 */
  unsure?: boolean;
  warning?: string;
};

const ROLE_OPTIONS: { value: JobRole; label: string }[] = [
  { value: "field_assistant", label: "現場人員" },
  { value: "site_supervisor", label: "工地主任" },
  { value: "office_staff", label: "辦公室助理" },
];

const SELECT = "block h-11 w-full rounded-md border border-border bg-white px-2 text-base outline-none focus-visible:border-accent";

let seq = 0;
const makeRow = (p: Partial<PersonDraft> = {}): Row => ({
  key: `r${++seq}`,
  name: "",
  role: "field_assistant",
  phone: "",
  username: "",
  ...p,
  different: false,
  error: null,
});

function matchText(m: Match): string {
  switch (m.kind) {
    case "new":
      return "新的人，會一起加進人員管理";
    case "employee":
      return "人員管理裡有這個人，帳號會連到他";
    case "account":
      return `已經有帳號了${m.username ? `（${m.username}${m.active ? "" : "，已停用"}）` : ""}，不會再建`;
    case "left":
      return "人員管理裡是離職，不會建";
    case "many":
      return "人員管理裡有兩位以上同名，請回帳號管理一個一個建";
    case "repeat":
      return "這份名單前面已經有這個人，不會再建";
  }
}

export function BulkAccounts({
  accounts,
  employees,
  taken,
}: {
  accounts: KnownAccount[];
  employees: FreeEmployee[];
  taken: string[];
}) {
  const router = useRouter();
  const [text, setText] = useState("");
  const [rows, setRows] = useState<Row[]>([]);
  const [made, setMade] = useState<Made[]>([]);
  const [progress, setProgress] = useState<{ done: number; total: number } | null>(null);
  const busy = progress !== null;

  // 剛建好的也算已經有帳號(重新整理回來之前)
  const known = useMemo<KnownAccount[]>(
    () => [...accounts, ...made.map((m) => ({ name: m.name, phone: null, username: m.username, active: true }))],
    [accounts, made],
  );
  const takenAll = useMemo(() => [...taken, ...made.map((m) => m.username)], [taken, made]);
  const checked = rows.map((row, i) => {
    const match: Match = !row.name.trim()
      ? { kind: "new" }
      : matchPerson(row, known, employees, rows.slice(0, i).filter((r) => r.name.trim()));
    const blocked = !row.different && match.kind !== "new" && match.kind !== "employee";
    return { row, match, blocked };
  });
  // 不會建的人不佔號碼,ym01、ym02 才會連著
  const usernames = assignUsernames(checked.filter((v) => !v.blocked).map((v) => v.row), takenAll);
  let nth = 0;
  const view = checked.map((v) => ({
    ...v,
    username: v.blocked ? "" : usernames[nth++],
    ready: v.row.name.trim() !== "" && !v.blocked,
  }));
  const ready = view.filter((v) => v.ready);

  const inList = new Set(rows.map((r) => r.name.trim()));
  const waiting = employees.filter((e) => e.active && isJobRole(e.role) && !inList.has(e.name) && !made.some((m) => m.name === e.name));

  function add(people: Partial<PersonDraft>[]) {
    const room = BULK_MAX - rows.length;
    if (people.length > room) toast.warning(`一次最多 ${BULK_MAX} 個人，其他的下一批再建`);
    setRows((list) => [...list.filter((r) => r.name.trim()), ...people.slice(0, room).map((p) => makeRow(p))]);
  }
  const patch = (key: string, next: Partial<Row>) =>
    setRows((list) => list.map((r) => (r.key === key ? { ...r, error: null, ...next } : r)));

  async function create() {
    const todo = ready.map(({ row, match, username }) => ({
      input: {
        key: row.key,
        name: row.name.trim(),
        role: row.role,
        phone: row.phone.trim(),
        username,
        password: newPassword(),
        employeeId: !row.different && match.kind === "employee" ? match.id : null,
        different: row.different,
      },
    }));
    setProgress({ done: 0, total: todo.length });
    let okCount = 0;
    let failCount = 0;
    try {
      for (let i = 0; i < todo.length; i += BULK_CHUNK) {
        const chunk = todo.slice(i, i + BULK_CHUNK).map((t) => t.input);
        const res = await createAccountsAction(chunk).catch(() => null);
        if (res && !res.ok) {
          toast.error(res.error);
          break;
        }
        const gone = new Set<string>();
        const added: Made[] = [];
        const errors = new Map<string, string>();
        for (const c of chunk) {
          const r = res?.results.find((x) => x.key === c.key);
          if (r && !r.ok) {
            errors.set(c.key, r.message ?? "沒有建成");
            failCount += 1;
            continue;
          }
          gone.add(c.key);
          okCount += r ? 1 : 0;
          added.push({ key: c.key, name: c.name, username: c.username, password: c.password, unsure: !r, warning: r?.message });
        }
        setMade((list) => [...list, ...added]);
        setRows((list) =>
          list
            .filter((r) => !gone.has(r.key))
            .map((r) => (errors.has(r.key) ? { ...r, error: errors.get(r.key)! } : r)),
        );
        setProgress({ done: Math.min(i + BULK_CHUNK, todo.length), total: todo.length });
        if (!res) {
          toast.error("沒有收到回覆，後面的先停下來", { description: "請看上面標「不確定」的那幾個" });
          break;
        }
      }
    } finally {
      setProgress(null);
    }
    if (okCount > 0) toast.success(`建好 ${okCount} 個帳號`);
    if (failCount > 0) toast.error(`${failCount} 個沒有建成，原因寫在那一列`);
    window.scrollTo({ top: 0, behavior: "smooth" });
    router.refresh();
  }

  return (
    <div className="space-y-6">
      {made.length > 0 && <MadeList made={made} />}

      <section>
        <label className="block">
          <span className="mb-1 block text-base font-medium text-primary">貼上名單</span>
          <Textarea
            value={text}
            onChange={(e) => setText(e.target.value)}
            rows={4}
            disabled={busy}
            placeholder={"一行一個人，後面可以寫職務和電話\n王小明 工地主任\n陳大同 現場人員 0900000000"}
            className="text-base"
          />
        </label>
        <div className="mt-3 flex flex-wrap gap-3">
          <Button
            type="button"
            className="h-11"
            disabled={busy || !text.trim()}
            onClick={() => {
              const people = parsePeople(text);
              if (people.length === 0) {
                toast.error("看不出名字，請一行寫一個人");
                return;
              }
              add(people);
              setText("");
            }}
          >
            放進下面的名單
          </Button>
          {waiting.length > 0 && (
            <Button
              type="button"
              variant="outline"
              className="h-auto min-h-11 whitespace-normal py-2"
              disabled={busy}
              onClick={() =>
                add(waiting.map((e) => ({ name: e.name, role: e.role as JobRole, phone: e.phone ?? "" })))
              }
            >
              加入人員管理裡還沒有帳號的 {waiting.length} 人
            </Button>
          )}
          <Button type="button" variant="outline" className="h-11" disabled={busy} onClick={() => setRows((l) => [...l, makeRow()])}>
            <Plus className="size-4" aria-hidden />
            加一列
          </Button>
        </div>
      </section>

      {view.length > 0 && (
        <section>
          <ul className="divide-y divide-divider rounded-md border border-border bg-card">
            {view.map(({ row, match, blocked, username }, i) => (
              <li key={row.key} className="px-4 py-3">
                <div className="grid grid-cols-2 gap-x-3 gap-y-2 md:grid-cols-[1.2fr_1fr_1.1fr_1.1fr_2.75rem] md:items-end">
                  <Field label="姓名">
                    <Input
                      value={row.name}
                      maxLength={60}
                      disabled={busy}
                      onChange={(e) => patch(row.key, { name: e.target.value, different: false })}
                      className="h-11 text-base"
                    />
                  </Field>
                  <Field label="職務">
                    <select
                      value={row.role}
                      disabled={busy}
                      onChange={(e) => patch(row.key, { role: e.target.value as JobRole })}
                      className={SELECT}
                    >
                      {ROLE_OPTIONS.map((o) => (
                        <option key={o.value} value={o.value}>
                          {o.label}
                        </option>
                      ))}
                    </select>
                  </Field>
                  <Field label="電話（選填）">
                    <Input
                      value={row.phone}
                      maxLength={40}
                      inputMode="tel"
                      disabled={busy}
                      onChange={(e) => patch(row.key, { phone: e.target.value })}
                      className="h-11 text-base"
                    />
                  </Field>
                  <Field label="登入帳號">
                    <Input
                      value={row.username}
                      placeholder={username}
                      maxLength={30}
                      autoCapitalize="none"
                      autoCorrect="off"
                      spellCheck={false}
                      disabled={busy || blocked}
                      onChange={(e) => patch(row.key, { username: e.target.value.toLowerCase() })}
                      className="h-11 font-mono text-base placeholder:text-foreground"
                    />
                  </Field>
                  <div className="col-span-2 flex items-center gap-3 md:contents">
                    <div className="min-w-0 flex-1 md:order-last md:col-span-5">
                      {row.name.trim() && (
                        <p
                          className={`break-words text-sm ${
                            row.error ? "text-destructive" : blocked ? "text-foreground" : "text-muted-foreground"
                          }`}
                        >
                          {row.error ?? (row.different ? "當成另一個人建" : matchText(match))}
                        </p>
                      )}
                      {(blocked || row.different) && match.kind !== "many" && (
                        <label className="mt-1 inline-flex min-h-11 items-center gap-2 text-sm text-foreground">
                          <input
                            type="checkbox"
                            checked={row.different}
                            disabled={busy}
                            onChange={(e) => patch(row.key, { different: e.target.checked })}
                            className="size-5 accent-primary"
                          />
                          只是同名，不是同一個人，照樣建
                        </label>
                      )}
                    </div>
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => setRows((list) => list.filter((r) => r.key !== row.key))}
                      aria-label={`拿掉第 ${i + 1} 列`}
                      className="inline-flex size-11 shrink-0 items-center justify-center rounded-md text-muted-foreground hover:bg-background disabled:opacity-50"
                    >
                      <X className="size-5" aria-hidden />
                    </button>
                  </div>
                </div>
              </li>
            ))}
          </ul>
          <div className="mt-4 flex flex-wrap items-center gap-x-4 gap-y-2">
            <Button type="button" className="h-12 px-6 text-base" disabled={busy || ready.length === 0} onClick={() => void create()}>
              {progress ? `建立中 ${progress.done}／${progress.total}…` : `建立 ${ready.length} 個帳號`}
            </Button>
            <p className="min-w-0 flex-1 basis-60 text-sm text-muted-foreground">
              初始密碼由系統產生，每個人不同，建好之後列在最上面。
            </p>
          </div>
        </section>
      )}
    </div>
  );
}

function Field({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <label className="block min-w-0">
      <span className="mb-1 block text-sm text-muted-foreground">{label}</span>
      {children}
    </label>
  );
}

/** 建好的帳號與初始密碼。密碼不存在系統裡,離開這一頁就看不到了 */
function MadeList({ made }: { made: Made[] }) {
  const [copied, setCopied] = useState<string | null>(null);
  const site = typeof window === "undefined" ? "" : window.location.origin;

  async function copy(key: string, text: string) {
    try {
      await navigator.clipboard.writeText(text);
      setCopied(key);
      setTimeout(() => setCopied((c) => (c === key ? null : c)), 2000);
    } catch {
      toast.error("這個瀏覽器不能自動複製，請手動選取");
    }
  }
  const icon = (key: string) => (copied === key ? <Check className="size-4" aria-hidden /> : <Copy className="size-4" aria-hidden />);

  return (
    <section className="rounded-md border border-border border-l-4 border-l-success bg-card">
      <div className="flex flex-wrap items-center gap-3 border-b border-divider px-4 py-3">
        <div className="min-w-0 flex-1 basis-60">
          <h2 className="text-lg font-semibold text-primary">建好的帳號</h2>
          <p className="text-sm text-foreground">密碼只在這一頁看得到，先複製給本人再離開。之後忘了可以改密碼。</p>
        </div>
        <Button
          type="button"
          variant="outline"
          className="h-11"
          onClick={() => void copy("all", made.map((m) => `${m.name}\t${m.username}\t${m.password}`).join("\n"))}
        >
          {icon("all")}
          {copied === "all" ? "複製好了" : "全部複製"}
        </Button>
      </div>
      <ul className="divide-y divide-divider">
        {made.map((m) => (
          <li key={m.key} className="flex flex-wrap items-center gap-x-4 gap-y-1 px-4 py-2.5">
            <div className="min-w-0 flex-1 basis-44">
              <p className="break-words text-base font-medium text-primary">{m.name}</p>
              <p className="break-all text-base text-foreground">
                <span className="text-sm text-muted-foreground">帳號 </span>
                <span className="font-mono">{m.username}</span>
                <span className="ml-3 text-sm text-muted-foreground">密碼 </span>
                <span className="font-mono">{m.password}</span>
              </p>
              {(m.unsure || m.warning) && (
                <p className="text-sm text-destructive">
                  {m.unsure ? "不確定：沒收到回覆，請到帳號管理看有沒有這個人" : m.warning}
                </p>
              )}
            </div>
            <Button
              type="button"
              variant="outline"
              className="h-11"
              onClick={() =>
                void copy(m.key, `${m.name}，裕民工務系統的登入資料：\n${site}\n帳號：${m.username}\n密碼：${m.password}\n登入之後可以在「我的帳號」改密碼。`)
              }
            >
              {icon(m.key)}
              {copied === m.key ? "複製好了" : "複製給他"}
            </Button>
          </li>
        ))}
      </ul>
      <div className="border-t border-divider px-4">
        <Link href="/accounts?show=never" className="inline-flex min-h-11 items-center text-sm text-accent underline-offset-2 hover:underline">
          看誰還沒登入過
        </Link>
      </div>
    </section>
  );
}
