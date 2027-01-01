import { getPerms, requirePerm } from "@/lib/perms/server";
import { loadCheckPeople } from "./data";
import { canConfirm, type Checker, type CheckPerson } from "./rules";

/** 出工核對的身分檢查:每個動作都重新問「我可不可以確認這個人」。過不了就 throw,訊息可以直接給使用者 */
export async function requireChecker(): Promise<Checker> {
  const actor = await requirePerm("mod.day-check");
  return { id: actor.id, role: actor.role, rollCall: (await getPerms(actor)).has("mod.payroll-attendance") };
}

export async function personIMayConfirm(me: Checker, userId: string): Promise<CheckPerson> {
  const [person] = await loadCheckPeople([userId]);
  if (!person) throw new Error("找不到這位員工，請重新整理");
  if (!canConfirm(me, person)) throw new Error(person.id === me.id ? "自己的要請別人確認" : "這位不是由你確認");
  return person;
}
