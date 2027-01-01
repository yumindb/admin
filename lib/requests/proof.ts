import type { createServiceClient } from "@/lib/supabase/server";

/** 申請單附的證明(津貼、請假)。放在私有的 hr-files,一人一個資料夾 */

export const HR_BUCKET = "hr-files";
const MAX_FILE = 3.5 * 1024 * 1024;

export type Proof = { ext: string; type: string; body: Buffer };

/** 看檔案開頭判斷真正的格式,不信任瀏覽器說的 */
function fileKind(b: Buffer): { ext: string; type: string } | null {
  if (b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return { ext: "jpg", type: "image/jpeg" };
  if (b.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return { ext: "png", type: "image/png" };
  if (b.toString("latin1", 0, 4) === "RIFF" && b.toString("latin1", 8, 12) === "WEBP") return { ext: "webp", type: "image/webp" };
  if (b.toString("latin1", 4, 8) === "ftyp" && /^(hei[cx]|hev|mif1|msf1)/.test(b.toString("latin1", 8, 12))) return { ext: "heic", type: "image/heic" };
  if (b.toString("latin1", 0, 5) === "%PDF-") return { ext: "pdf", type: "application/pdf" };
  return null;
}

/** 沒附 → null;太大、不是照片或 PDF → 丟出寫給人看的句子 */
export async function readProof(file: FormDataEntryValue | null): Promise<Proof | null> {
  if (!(file instanceof File) || file.size === 0) return null;
  if (file.size > MAX_FILE) throw new Error("檔案太大，請用 3 MB 以內的照片或 PDF");
  const body = Buffer.from(await file.arrayBuffer());
  const kind = fileKind(body);
  if (!kind) throw new Error("證明要是照片或 PDF");
  return { ...kind, body };
}

export async function storeProof(db: ReturnType<typeof createServiceClient>, userId: string, proof: Proof): Promise<string> {
  const path = `${userId}/${crypto.randomUUID()}.${proof.ext}`;
  const up = await db.storage.from(HR_BUCKET).upload(path, proof.body, { contentType: proof.type });
  if (up.error) throw new Error("證明傳不上去，請再試一次");
  return path;
}
