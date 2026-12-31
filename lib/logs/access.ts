/**
 * 施工日誌「誰能寫、誰能改」— 頁面按鈕、修改頁、server action 共用一份(純函式)。
 * 請假代理人(現場人員)不在這裡:他們的權限從假單來(lib/logs/proxy.ts)。
 */
type Perms = ReadonlySet<string>;

/** 新建、簽名送出、複製日誌 */
export function canWriteLogs(role: string, perms: Perms): boolean {
  return (role === "site_supervisor" || role === "owner") && perms.has("logs.write");
}

/** 送出之後(簽核中、已退回)直接改內容:主任改自己的;辦公室助理、核定人改任何一份 */
export function canReviseLog(role: string, perms: Perms, isSelf: boolean): boolean {
  if (role === "site_supervisor") return isSelf && perms.has("logs.write");
  if (role === "office_staff") return perms.has("mod.approvals");
  if (role === "owner") return perms.has("mod.approvals") || perms.has("logs.write");
  return false;
}

/** 看得到全部日誌;沒有的現場人員只看得到自己代理寫的 */
export function onlyOwnLogs(role: string, perms: Perms): boolean {
  return role === "field_assistant" && !perms.has("mod.logs");
}
