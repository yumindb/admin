/**
 * AI 回答的「小型 Markdown」解析：段落、條列、標題、表格、**粗體**、`程式碼`、[連結](/路徑)。
 * 只做這幾種，結果交給 React 畫（不用 dangerouslySetInnerHTML，AI 的文字不會變成 HTML）。
 *
 * 連結只接受站內路徑（/ 開頭、不是 //）— AI 給的外部網址一律當純文字。
 * 純函式，有測試（lib/__tests__/ask-markdown.test.ts）。
 */

export type Inline =
  | { type: "text"; text: string }
  | { type: "bold"; text: string }
  | { type: "code"; text: string }
  | { type: "link"; text: string; href: string };

export type Block =
  | { type: "p"; inline: Inline[] }
  | { type: "h"; inline: Inline[] }
  | { type: "ul"; items: Inline[][] }
  | { type: "ol"; items: Inline[][] }
  | { type: "table"; head: Inline[][]; rows: Inline[][][] };

const INLINE_RE = /\*\*([^*]+)\*\*|`([^`]+)`|\[([^\]]+)\]\(([^)\s]+)\)/g;

export function isSafeInternalHref(href: string): boolean {
  return /^\/(?!\/)[A-Za-z0-9\-._~/?=&%#\[\]]*$/.test(href);
}

export function parseInline(text: string): Inline[] {
  const out: Inline[] = [];
  let last = 0;
  for (const m of text.matchAll(INLINE_RE)) {
    const idx = m.index ?? 0;
    if (idx > last) out.push({ type: "text", text: text.slice(last, idx) });
    if (m[1] !== undefined) out.push({ type: "bold", text: m[1] });
    else if (m[2] !== undefined) out.push({ type: "code", text: m[2] });
    else if (m[3] !== undefined) {
      const href = m[4];
      if (isSafeInternalHref(href)) out.push({ type: "link", text: m[3], href });
      else out.push({ type: "text", text: m[3] });
    }
    last = idx + m[0].length;
  }
  if (last < text.length) out.push({ type: "text", text: text.slice(last) });
  return out;
}

function splitRow(line: string): string[] {
  return line
    .trim()
    .replace(/^\|/, "")
    .replace(/\|$/, "")
    .split("|")
    .map((c) => c.trim());
}

const TABLE_SEP = /^\s*\|?\s*:?-{2,}:?\s*(\|\s*:?-{2,}:?\s*)*\|?\s*$/;

export function parseAnswer(src: string): Block[] {
  const lines = src.replace(/\r\n/g, "\n").split("\n");
  const blocks: Block[] = [];
  let para: string[] = [];
  const flush = () => {
    if (para.length) blocks.push({ type: "p", inline: parseInline(para.join("\n")) });
    para = [];
  };

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const trimmed = line.trim();
    if (!trimmed) {
      flush();
      continue;
    }
    // 表格：表頭列 + 分隔列
    if (trimmed.includes("|") && i + 1 < lines.length && TABLE_SEP.test(lines[i + 1])) {
      flush();
      const head = splitRow(trimmed).map(parseInline);
      const rows: Inline[][][] = [];
      i += 2;
      while (i < lines.length && lines[i].trim().includes("|")) {
        rows.push(splitRow(lines[i]).map(parseInline));
        i++;
      }
      i--;
      blocks.push({ type: "table", head, rows });
      continue;
    }
    const h = /^#{1,4}\s+(.*)$/.exec(trimmed);
    if (h) {
      flush();
      blocks.push({ type: "h", inline: parseInline(h[1]) });
      continue;
    }
    const ul = /^[-*•]\s+(.*)$/.exec(trimmed);
    const ol = /^\d+[.)]\s+(.*)$/.exec(trimmed);
    if (ul || ol) {
      flush();
      const kind = ul ? "ul" : "ol";
      const items: Inline[][] = [];
      while (i < lines.length) {
        const t = lines[i].trim();
        const m = kind === "ul" ? /^[-*•]\s+(.*)$/.exec(t) : /^\d+[.)]\s+(.*)$/.exec(t);
        if (!m) break;
        items.push(parseInline(m[1]));
        i++;
      }
      i--;
      blocks.push({ type: kind, items });
      continue;
    }
    para.push(trimmed);
  }
  flush();
  return blocks;
}
