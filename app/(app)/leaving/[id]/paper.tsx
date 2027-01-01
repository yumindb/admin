import {
  LEAVING_REASONS,
  LEAVING_TASKS,
  LEAVING_UNITS,
  type Leaving,
} from "@/lib/leaving/types";
import type { LeavingDetail } from "@/lib/leaving/data";
import { REQUEST_STEPS, REQUEST_STEP_LABEL } from "@/lib/requests/types";
import { dayText } from "../../requests/ui";

/** 只有列印時出現:照紙本的格式。本人提出的印離職申請書,曠職的印終止勞動契約通知書 */
export function LeavingPaper({ detail, signature }: { detail: LeavingDetail; signature: string | null }) {
  return (
    <div className="hidden text-black print:block">
      {detail.leaving.kind === "fire" ? <Notice detail={detail} /> : <Application detail={detail} signature={signature} />}
    </div>
  );
}

const cell = "border border-black px-2 py-1.5 align-top";
const head = `${cell} w-28 whitespace-nowrap font-medium`;

function Title({ detail, text }: { detail: LeavingDetail; text: string }) {
  return (
    <header className="mb-4 text-center">
      {detail.person.company && <p className="text-base">{detail.person.company}</p>}
      <h1 className="text-2xl font-semibold text-black">{text}</h1>
      <p className="mt-1 text-right text-sm tabular-nums">{detail.leaving.form_no}</p>
    </header>
  );
}

function Application({ detail, signature }: { detail: LeavingDetail; signature: string | null }) {
  const { leaving: l, person, signs } = detail;
  return (
    <>
      <Title detail={detail} text="離職申請書" />
      <table className="w-full border-collapse text-sm">
        <tbody>
          <tr>
            <th className={head}>姓名</th>
            <td className={cell}>{person.name}</td>
            <th className={head}>擔任工作</th>
            <td className={cell}>{l.job}</td>
          </tr>
          <tr>
            <th className={head}>到職日期</th>
            <td className={cell}>{person.hiredOn ? dayText(person.hiredOn) : ""}</td>
            <th className={head}>提出日期</th>
            <td className={cell}>{dayText(l.applied_on)}</td>
          </tr>
          <tr>
            <th className={head}>擬離職日期</th>
            <td className={cell}>{dayText(l.plan_on)}</td>
            <th className={head}>實際離職日期</th>
            <td className={cell}>{dayText(l.last_on)}</td>
          </tr>
          <tr>
            <th className={head}>離職原因</th>
            <td className={cell} colSpan={3}>
              {LEAVING_REASONS.map((r) => (
                <span key={r} className="mr-4 inline-block">
                  {r === l.reason ? "☑" : "☐"} {r}
                </span>
              ))}
            </td>
          </tr>
          <tr>
            <th className={head}>說明</th>
            <td className={`${cell} h-16 whitespace-pre-line`} colSpan={3}>
              {l.note}
            </td>
          </tr>
          <tr>
            <th className={head}>申請人簽名</th>
            <td className={`${cell} h-20`} colSpan={3}>
              {signature ? (
                // 私有檔案的暫時連結,不走圖片最佳化
                // eslint-disable-next-line @next/next/no-img-element
                <img src={signature} alt="" className="h-16 w-auto" />
              ) : l.entered_by ? (
                "（紙本簽名）"
              ) : null}
            </td>
          </tr>
          <tr>
            <th className={head}>簽收</th>
            <td className={`${cell} tabular-nums`} colSpan={3}>
              {REQUEST_STEPS.map((step) => {
                const s = signs.find((x) => x.step === step);
                return (
                  <span key={step} className="mr-8 inline-block">
                    {REQUEST_STEP_LABEL[step]}：{s?.signer ?? "＿＿＿＿＿＿"}
                  </span>
                );
              })}
            </td>
          </tr>
        </tbody>
      </table>
      <h2 className="mb-1.5 mt-4 text-base font-semibold text-black">各單位移交</h2>
      <Handovers leaving={l} />
    </>
  );
}

function Handovers({ leaving: l }: { leaving: Leaving }) {
  return (
    <>
      <table className="w-full border-collapse text-sm">
        <thead>
          <tr>
            {["單位", "應移交事項", "說明", "未清物金額", "接收人", "主管"].map((t) => (
              <th key={t} className={`${cell} whitespace-nowrap font-medium`}>
                {t}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {LEAVING_UNITS.map((u) => {
            const h = l.hand[u] ?? {};
            return (
              <tr key={u}>
                <td className={`${cell} whitespace-nowrap`}>{u}</td>
                <td className={`${cell} whitespace-pre-line`}>{h.skip ? "不用移交" : h.items}</td>
                <td className={`${cell} whitespace-pre-line`}>{h.note}</td>
                <td className={`${cell} text-right tabular-nums`}>{h.debt ? h.debt.toLocaleString("zh-TW") : ""}</td>
                <td className={`${cell} h-10 whitespace-nowrap`}>{h.receiver}</td>
                <td className={`${cell} whitespace-nowrap`}>{h.boss}</td>
              </tr>
            );
          })}
        </tbody>
      </table>
      <p className="mt-3 text-sm tabular-nums">
        {LEAVING_TASKS.map((t) => (
          <span key={t.key} className="mr-6 inline-block">
            {l.tasks[t.key] ? "☑" : "☐"} {t.label}
            {l.tasks[t.key] && `（${dayText(l.tasks[t.key]!)}）`}
          </span>
        ))}
      </p>
    </>
  );
}

function Notice({ detail }: { detail: LeavingDetail }) {
  const { leaving: l, person } = detail;
  const days = l.fire?.days ?? [];
  const awol = l.reason.includes("曠職");
  return (
    <>
      <Title detail={detail} text="終止勞動契約通知書" />
      <div className="space-y-4 text-base leading-8 tabular-nums">
        <p>受通知人：{person.name}</p>
        <p>
          {awol
            ? `你從 ${dayText(days[0] ?? l.last_on)} 起未請假、未通知即未到工，曠職共 ${days.length} 天（${days.map(dayText).join("、")}）。公司依勞動基準法第 12 條第 1 項第 6 款，自 ${dayText(l.last_on)} 起終止勞動契約。`
            : `退職原因：${l.reason}${l.note ? `（${l.note}）` : ""}。離職日期 ${dayText(l.last_on)}。`}
        </p>
        <p>薪水依規定結清，匯入本人薪水帳戶。公司的工具、證件請交還管理處。</p>
        <p>
          通知方式：{l.fire?.how}　通知日期：{dayText(l.last_on)}
        </p>
        <p className="pt-10">公司（印章）：{person.company}</p>
      </div>
      {/* 通知書是給本人的,內部的移交表另外一頁 */}
      <h2 className="mb-1.5 break-before-page text-base font-semibold text-black">各單位移交：{person.name}</h2>
      <Handovers leaving={l} />
    </>
  );
}
