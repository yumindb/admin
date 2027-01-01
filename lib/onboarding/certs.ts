import { CERTS_MAX, oshCertName, type FileKey, type Files, type JoinForm } from "./rules";

export type ArriveCert = { kind: "cert" | "health"; name: string; exp_on: string | null; files: string[] };

/** 報到附的證照、職安卡、體檢報告 → 到職時歸檔到「證照」 */
export function arriveCerts(row: { form: JoinForm; files: Files }): ArriveCert[] {
  const out: ArriveCert[] = [];
  const { osh, certs = [] } = row.form;
  if (osh && osh !== "沒有" && row.files.osh) out.push({ kind: "cert", name: oshCertName(osh), exp_on: null, files: [row.files.osh] });
  for (let i = 0; i < CERTS_MAX; i++) {
    const c = certs[i];
    const file = row.files[`cert${i + 1}` as FileKey];
    if (c?.name && file) out.push({ kind: "cert", name: c.name, exp_on: c.exp || null, files: [file] });
  }
  if (row.files.health) out.push({ kind: "health", name: "體格檢查報告", exp_on: null, files: [row.files.health] });
  return out;
}
