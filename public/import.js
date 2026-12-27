// I01 导入边界集中在此，界面与单测共用同一组数字，避免文案与校验漂移。
// EPUB 同时按书脊顺序与目录条目（nav / NCX）记录章节标题与起始字位，
// 交给 chapters.js 拼接正文，使目录跳转与正文逐字对齐。
import {
  SEGMENT_LENGTH,
  SEGMENT_MIN_GAP,
  TITLE_MAX,
  chaptersFromText,
  epubContent,
  normalizeChapters,
  normalizeText,
} from "./chapters.js";
export const LIMITS = Object.freeze({
  file: 32 * 1024 * 1024, // 单本上限严格 32 MiB
  entries: 12000, // EPUB 目录项数
  entry: 8 * 1024 * 1024, // EPUB 单项解压后
  text: 32 * 1024 * 1024, // EPUB 正文累计
});
const crcTable = Array.from({ length: 256 }, (_, value) => {
  for (let i = 0; i < 8; i++)
    value = value & 1 ? 0xedb88320 ^ (value >>> 1) : value >>> 1;
  return value;
});
export function decodeText(buffer) {
  const head = new Uint8Array(buffer, 0, Math.min(2, buffer.byteLength));
  if (head[0] === 255 && head[1] === 254)
    return new TextDecoder("utf-16le").decode(buffer);
  if (head[0] === 254 && head[1] === 255)
    return new TextDecoder("utf-16be").decode(buffer);
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(buffer);
  } catch {
    return new TextDecoder("gb18030", { fatal: true }).decode(buffer);
  }
}
// EPUB 的项数、单项与累计三项上限；返回空串表示在范围内。
export function epubBudget({ count, size = 0, total = 0 }) {
  if (count > LIMITS.entries) return "此书资源数量超过导入上限。";
  if (size > LIMITS.entry) return "单项章节超过导入上限。";
  if (total + size > LIMITS.text) return "正文累计超过导入上限。";
  return "";
}
const ENTITIES = {
  amp: "&",
  lt: "<",
  gt: ">",
  quot: '"',
  apos: "'",
  nbsp: " ",
  ensp: " ",
  emsp: " ",
  thinsp: " ",
  mdash: "—",
  ndash: "–",
  hellip: "…",
  ldquo: "“",
  rdquo: "”",
  lsquo: "‘",
  rsquo: "’",
  laquo: "«",
  raquo: "»",
  middot: "·",
  bull: "•",
  copy: "©",
  reg: "®",
  trade: "™",
  times: "×",
  divide: "÷",
  deg: "°",
  plusmn: "±",
  euro: "€",
  pound: "£",
  yen: "¥",
  cent: "¢",
  sect: "§",
  para: "¶",
  frac12: "½",
  frac14: "¼",
  frac34: "¾",
  sup2: "²",
  sup3: "³",
  micro: "µ",
  larr: "←",
  uarr: "↑",
  rarr: "→",
  darr: "↓",
  harr: "↔",
  hearts: "♥",
  spades: "♠",
  clubs: "♣",
  diams: "♦",
  zwnj: "",
  zwj: "",
  shy: "",
};
export function decodeEntities(value) {
  return String(value ?? "").replace(
    /&(#x[0-9a-fA-F]+|#\d+|[a-zA-Z][a-zA-Z0-9]+);/g,
    (all, body) => {
      if (body[0] === "#") {
        const code =
          body[1] === "x" || body[1] === "X"
            ? parseInt(body.slice(2), 16)
            : parseInt(body.slice(1), 10);
        if (
          !Number.isFinite(code) ||
          code < 0 ||
          code > 0x10ffff ||
          (code >= 0xd800 && code <= 0xdfff)
        )
          return all;
        return String.fromCodePoint(code);
      }
      const named = ENTITIES[body.toLowerCase()];
      return named === undefined ? all : named;
    },
  );
}
const CJK = /[\u2e80-\u9fff\uac00-\ud7af\uf900-\ufaff\uff00-\uffef\u3000-\u303f]/;
function joinWrappedLines(lines) {
  let out = "";
  for (const raw of lines) {
    const line = raw.trim();
    if (!line) continue;
    if (!out) {
      out = line;
      continue;
    }
    const tight = CJK.test(out[out.length - 1]) && CJK.test(line[0]);
    out += (tight ? "" : " ") + line;
  }
  return out;
}
// 把段落 / 标题块拼成最终正文，同时记录标题在原文字位，与 locator 的
// 「内容哈希 + 字位」完全一致：章节起点就是标题首字在规范化正文中的位置。
function assembleBlocks(blocks) {
  const parts = [];
  const headings = [];
  let cursor = 0;
  for (const block of blocks) {
    const value = normalizeText(block.text);
    if (!value) continue;
    if (parts.length) cursor += 2;
    if (block.level) {
      const title = value.replace(/\s+/g, " ").trim().slice(0, TITLE_MAX);
      if (title) headings.push({ title, start: cursor, level: block.level });
    }
    parts.push(value);
    cursor += value.length;
  }
  return { text: parts.join("\n\n"), headings };
}
// 标题生成章节；不足两条时沿用文本切分与篇幅分段兜底，保证目录永远可用。
function chaptersFromHeadings(text, headings) {
  const seen = new Set();
  const list = [];
  for (const item of headings) {
    const title = String(item.title ?? "")
      .replace(/\s+/g, " ")
      .trim()
      .slice(0, TITLE_MAX);
    if (!title || item.start < 0 || item.start >= text.length || seen.has(item.start))
      continue;
    seen.add(item.start);
    list.push({ title, start: item.start });
  }
  if (list.length >= 2) return normalizeChapters(list, text.length);
  if (list.length === 1) {
    const head = list[0];
    const result = head.start > 0 ? [{ title: "开篇", start: 0 }, head] : [head];
    const tail = head.start + SEGMENT_LENGTH;
    if (text.length - tail > SEGMENT_MIN_GAP) {
      let index = 2;
      for (let at = tail; at < text.length; at += SEGMENT_LENGTH)
        result.push({ title: "第 " + index++ + " 段", start: at });
    }
    return normalizeChapters(result, text.length);
  }
  return chaptersFromText(text);
}
function stripInlineMarkdown(input) {
  const saved = [];
  let value = String(input ?? "").replace(
    /\\([\\`*_{}[\]()#+\-.!>~|])/g,
    (_, ch) => {
      saved.push(ch);
      return "\u0001" + (saved.length - 1) + "\u0002";
    },
  );
  value = value
    .replace(/``+([\s\S]*?)``+/g, "$1")
    .replace(/`([^`\n]+)`/g, "$1")
    .replace(/!\[([^\]]*)\]\((?:[^()]|\([^)]*\))*\)/g, "$1")
    .replace(/\[([^\]]+)\]\((?:[^()]|\([^)]*\))*\)/g, "$1")
    .replace(/\[([^\]]+)\]\[[^\]]*\]/g, "$1")
    .replace(/<((?:https?|mailto):[^>\s]+)>/gi, "$1")
    .replace(/<\/?[a-zA-Z][^>]*>/g, "")
    .replace(/(\*\*\*|___)(?=\S)([\s\S]*?\S)\1/g, "$2")
    .replace(/(\*\*|__)(?=\S)([\s\S]*?\S)\1/g, "$2")
    .replace(/~~(?=\S)([\s\S]*?\S)~~/g, "$1")
    .replace(/\*(?=\S)([^*\n]*?\S)\*/g, "$1")
    .replace(/(^|[^\w])_(?=\S)([^_\n]*?\S)_(?=[^\w]|$)/g, "$1$2");
  value = decodeEntities(value);
  value = value.replace(/\u0001(\d+)\u0002/g, (_, n) => saved[Number(n)] ?? "");
  return value.replace(/[ \t]+/g, " ").trim();
}
const MD_ATX = /^ {0,3}(#{1,6})(?:[ \t]+(.*?))?[ \t]*$/;
const MD_HR = /^ {0,3}([-*_])(?:[ \t]*\1){2,}[ \t]*$/;
const MD_FENCE = /^ {0,3}(`{3,}|~{3,})/;
const MD_SETEXT = /^ {0,3}(=+|-+)[ \t]*$/;
const MD_LIST = /^ {0,3}(?:[-*+]|\d+[.)])[ \t]+(.*)$/;
const MD_QUOTE = /^ {0,3}>/;
const MD_LINK_DEF = /^ {0,3}\[[^\]]+\]:\s*\S+/;
function mdStartsBlock(line) {
  return (
    MD_ATX.test(line) ||
    MD_HR.test(line) ||
    MD_FENCE.test(line) ||
    MD_LIST.test(line) ||
    MD_QUOTE.test(line) ||
    MD_LINK_DEF.test(line)
  );
}
export function readMarkdown(source) {
  const raw = String(source ?? "")
    .replace(/^\ufeff/, "")
    .replace(/\r\n?/g, "\n");
  const lines = raw.split("\n");
  const blocks = [];
  let title = "";
  let i = 0;
  // 仅当开头的 --- 块每行都是 key: value 时按 front matter 跳过，避免误吃分隔线。
  if (lines[0]?.trim() === "---") {
    let end = -1;
    for (let j = 1; j < Math.min(lines.length, 64); j++) {
      const line = lines[j].trim();
      if (line === "---" || line === "...") {
        end = j;
        break;
      }
    }
    if (
      end > 0 &&
      lines
        .slice(1, end)
        .every((line) => !line.trim() || /^[\w-]+\s*:/.test(line.trim()))
    ) {
      const meta = lines.slice(1, end).find((line) => /^title\s*:/i.test(line.trim()));
      if (meta)
        title = stripInlineMarkdown(
          meta.trim().replace(/^title\s*:\s*/i, "").replace(/^["']|["']$/g, ""),
        ).slice(0, 120);
      i = end + 1;
    }
  }
  let paragraph = [];
  const flush = () => {
    if (!paragraph.length) return;
    const value = stripInlineMarkdown(joinWrappedLines(paragraph));
    paragraph = [];
    if (value) blocks.push({ text: value, level: 0 });
  };
  while (i < lines.length) {
    const line = lines[i];
    const trimmed = line.trim();
    if (!trimmed) {
      flush();
      i++;
      continue;
    }
    const fence = MD_FENCE.exec(line);
    if (fence) {
      flush();
      const marker = fence[1][0];
      const length = fence[1].length;
      i++;
      const code = [];
      while (i < lines.length) {
        const closing = /^ {0,3}(`{3,}|~{3,})[ \t]*$/.exec(lines[i]);
        if (closing && closing[1][0] === marker && closing[1].length >= length) {
          i++;
          break;
        }
        code.push(lines[i].replace(/\s+$/, ""));
        i++;
      }
      if (code.some((row) => row.trim())) blocks.push({ text: code.join("\n"), level: 0 });
      continue;
    }
    if (MD_ATX.test(line) || MD_HR.test(line) || MD_LIST.test(line) || MD_QUOTE.test(line) || MD_LINK_DEF.test(line))
      flush();
    if (MD_LINK_DEF.test(line) || MD_HR.test(line)) {
      i++;
      continue;
    }
    // Setext 标题：下一行是 === 或 ---，且当前行不是其它块级语法。
    if (
      !mdStartsBlock(line) &&
      i + 1 < lines.length &&
      MD_SETEXT.test(lines[i + 1]) &&
      trimmed
    ) {
      flush();
      const text = stripInlineMarkdown(trimmed);
      if (text) blocks.push({ text, level: lines[i + 1].trim()[0] === "=" ? 1 : 2 });
      i += 2;
      continue;
    }
    const atx = MD_ATX.exec(line);
    if (atx) {
      flush();
      const content = (atx[2] || "").replace(/[ \t]+#+[ \t]*$/, "");
      const text = stripInlineMarkdown(content);
      if (text) blocks.push({ text, level: atx[1].length });
      i++;
      continue;
    }
    if (MD_QUOTE.test(line)) {
      flush();
      const quote = [];
      while (i < lines.length && MD_QUOTE.test(lines[i])) {
        quote.push(lines[i].replace(/^ {0,3}>[ \t]?/, ""));
        i++;
      }
      const value = stripInlineMarkdown(joinWrappedLines(quote));
      if (value) blocks.push({ text: value, level: 0 });
      continue;
    }
    const item = MD_LIST.exec(line);
    if (item) {
      flush();
      const value = stripInlineMarkdown(item[1]);
      if (value) blocks.push({ text: value, level: 0 });
      i++;
      continue;
    }
    paragraph.push(trimmed);
    i++;
  }
  flush();
  const { text, headings } = assembleBlocks(blocks);
  const firstH1 = headings.find((item) => item.level === 1)?.title;
  return {
    title: title || firstH1 || "",
    text,
    chapters: chaptersFromHeadings(text, headings),
  };
}
const HTML_SKIP = new Set([
  "script",
  "style",
  "noscript",
  "template",
  "svg",
  "title",
  "iframe",
  "object",
  "canvas",
]);
const HTML_BLOCK = new Set([
  "address",
  "article",
  "aside",
  "blockquote",
  "dd",
  "div",
  "dl",
  "dt",
  "fieldset",
  "figcaption",
  "figure",
  "footer",
  "form",
  "header",
  "hr",
  "li",
  "main",
  "nav",
  "ol",
  "p",
  "pre",
  "section",
  "table",
  "tbody",
  "tfoot",
  "thead",
  "tr",
  "ul",
]);
export function readHtml(source) {
  const html = String(source ?? "").replace(/\r\n?/g, "\n");
  const lower = html.toLowerCase();
  let title = "";
  const titleMatch = /<title\b[^>]*>([\s\S]*?)<\/title\s*>/i.exec(html);
  if (titleMatch)
    title = decodeEntities(titleMatch[1].replace(/<[^>]*>/g, " "))
      .replace(/\s+/g, " ")
      .trim()
      .slice(0, 120);
  const blocks = [];
  let buffer = "";
  let heading = 0;
  let pre = 0;
  const flush = () => {
    const text = buffer.replace(/^[ \t\n]+|[ \t\n]+$/g, "");
    if (text.trim()) blocks.push({ text, level: heading });
    buffer = "";
    heading = 0;
  };
  const append = (chunk, preserve = false) => {
    if (!chunk) return;
    let value = decodeEntities(chunk);
    if (preserve) value = value.replace(/\r\n?/g, "\n");
    else {
      value = value.replace(/[ \t\r\n\f]+/g, " ");
      if (buffer.endsWith(" ") && value.startsWith(" ")) value = value.slice(1);
    }
    buffer += value;
  };
  const tagRe = /<(\/?)([a-zA-Z][a-zA-Z0-9:-]*)((?:"[^"]*"|'[^']*'|[^'">])*)>/y;
  let i = 0;
  while (i < html.length) {
    const lt = html.indexOf("<", i);
    if (lt < 0) {
      append(html.slice(i), pre > 0);
      break;
    }
    if (lt > i) append(html.slice(i, lt), pre > 0);
    i = lt;
    if (html.startsWith("<!--", i)) {
      const end = html.indexOf("-->", i + 4);
      i = end < 0 ? html.length : end + 3;
      continue;
    }
    if (lower.startsWith("<![cdata[", i)) {
      const end = html.indexOf("]]>", i + 9);
      append(html.slice(i + 9, end < 0 ? html.length : end), pre > 0);
      i = end < 0 ? html.length : end + 3;
      continue;
    }
    if (html[i + 1] === "!" || html[i + 1] === "?") {
      const end = html.indexOf(">", i + 1);
      i = end < 0 ? html.length : end + 1;
      continue;
    }
    tagRe.lastIndex = i;
    const match = tagRe.exec(html);
    if (!match) {
      append("<", pre > 0);
      i++;
      continue;
    }
    const closing = match[1] === "/";
    const name = match[2].toLowerCase();
    const attrs = match[3] || "";
    const selfClosing = /\/\s*$/.test(attrs);
    i = tagRe.lastIndex;
    if (selfClosing) continue;
    if (!closing && HTML_SKIP.has(name)) {
      const end = lower.indexOf("</" + name, i);
      if (end < 0) i = html.length;
      else {
        const gt = html.indexOf(">", end);
        i = gt < 0 ? html.length : gt + 1;
      }
      continue;
    }
    if (name === "br") {
      if (heading) append(" ");
      else buffer += "\n";
      continue;
    }
    if (!closing) {
      if (name === "pre") {
        flush();
        pre++;
        continue;
      }
      if (/^h[1-6]$/.test(name)) {
        flush();
        heading = Number(name[1]);
        continue;
      }
      if (HTML_BLOCK.has(name)) {
        flush();
        continue;
      }
      if (name === "td" || name === "th") buffer += " ";
      continue;
    }
    if (name === "pre") {
      if (pre > 0) pre--;
      if (pre === 0) flush();
      continue;
    }
    if (/^h[1-6]$/.test(name)) {
      if (heading === Number(name[1])) flush();
      continue;
    }
    if (HTML_BLOCK.has(name)) flush();
  }
  flush();
  const { text, headings } = assembleBlocks(blocks);
  const firstH1 = headings.find((item) => item.level === 1)?.title;
  return {
    title: title || firstH1 || "",
    text,
    chapters: chaptersFromHeadings(text, headings),
  };
}
function docxBudget({ count, size = 0, total = 0 }) {
  if (count > LIMITS.entries) return "文档内部文件数量超过导入上限。";
  if (total + size > LIMITS.text) return "文档正文累计超过导入上限。";
  return "";
}
function xmlAttr(source, name) {
  const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const match = new RegExp(
    "(?:^|\\s)" + escaped + "\\s*=\\s*(?:\"([^\"]*)\"|'([^']*)')",
  ).exec(source);
  return match ? decodeEntities(match[1] ?? match[2] ?? "") : null;
}
function findTagEnd(xml, from) {
  let quote = "";
  for (let i = from + 1; i < xml.length; i++) {
    const ch = xml[i];
    if (quote) {
      if (ch === quote) quote = "";
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
      continue;
    }
    if (ch === ">") return i;
  }
  return -1;
}
function skipElement(xml, from, name) {
  let depth = 1;
  let i = from;
  while (i < xml.length) {
    const lt = xml.indexOf("<", i);
    if (lt < 0) return xml.length;
    if (xml.startsWith("<!--", lt)) {
      const end = xml.indexOf("-->", lt + 4);
      i = end < 0 ? xml.length : end + 3;
      continue;
    }
    const gt = findTagEnd(xml, lt);
    if (gt < 0) return xml.length;
    const raw = xml.slice(lt + 1, gt);
    i = gt + 1;
    if (raw[0] === "/") {
      if (raw.slice(1).trim() === name && --depth === 0) return i;
    } else if (raw[0] !== "!" && raw[0] !== "?" && !/\/\s*$/.test(raw)) {
      const tag = raw.split(/[\s/]/)[0];
      if (tag === name) depth++;
    }
  }
  return xml.length;
}
function docxHeadingLevel(name) {
  const value = String(name ?? "").trim();
  const match = /^(?:heading|标题)\s*([1-9])$/i.exec(value);
  if (match) return Number(match[1]);
  if (/^(?:title|标题)$/i.test(value)) return 1;
  return 0;
}
function parseDocxStyles(xml) {
  const styles = new Map();
  if (!xml) return styles;
  const re = /<w:style\b([^>]*)>([\s\S]*?)<\/w:style>/g;
  let match;
  while ((match = re.exec(xml))) {
    const id = xmlAttr(match[1], "w:styleId");
    if (!id) continue;
    const body = match[2];
    const name = /<w:name\b([^>]*)\/?>/.exec(body);
    const basedOn = /<w:basedOn\b([^>]*)\/?>/.exec(body);
    const outline = /<w:outlineLvl\b([^>]*)\/?>/.exec(body);
    const outlineValue = outline ? Number(xmlAttr(outline[1], "w:val")) : NaN;
    styles.set(id, {
      name: name ? xmlAttr(name[1], "w:val") || "" : "",
      basedOn: basedOn ? xmlAttr(basedOn[1], "w:val") || "" : "",
      outline:
        Number.isInteger(outlineValue) && outlineValue >= 0 && outlineValue <= 8
          ? outlineValue
          : null,
    });
  }
  return styles;
}
function docxStyleLevel(id, styles, seen = new Set()) {
  if (!id || seen.has(id)) return 0;
  seen.add(id);
  const style = styles.get(id);
  if (!style) return docxHeadingLevel(id);
  if (style.outline !== null) return style.outline + 1;
  const byName = docxHeadingLevel(style.name);
  if (byName) return byName;
  const byId = docxHeadingLevel(id);
  if (byId) return byId;
  return style.basedOn ? docxStyleLevel(style.basedOn, styles, seen) : 0;
}
// 解析 document.xml：段落按出现顺序保留，w:t 只取可见文字，w:tab / w:br 转成
// 空白与换行；图片与文本框等容器整段跳过。标题层级取段落样式或 outlineLvl。
function docxBlocks(xml, styles) {
  if (!xml) return [];
  const blocks = [];
  let text = "";
  let styleId = "";
  let outline = null;
  let inParagraph = false;
  const finish = () => {
    if (!inParagraph) return;
    const value = text.replace(/\r\n?/g, "\n").trim();
    if (value) {
      let level = outline !== null ? outline + 1 : docxStyleLevel(styleId, styles);
      if (level < 0 || level > 9) level = 0;
      blocks.push({ text: value, level });
    }
    text = "";
    styleId = "";
    outline = null;
    inParagraph = false;
  };
  let i = 0;
  while (i < xml.length) {
    const lt = xml.indexOf("<", i);
    if (lt < 0) break;
    if (xml.startsWith("<!--", lt)) {
      const end = xml.indexOf("-->", lt + 4);
      i = end < 0 ? xml.length : end + 3;
      continue;
    }
    if (xml.startsWith("<![CDATA[", lt)) {
      const end = xml.indexOf("]]>", lt + 9);
      i = end < 0 ? xml.length : end + 3;
      continue;
    }
    const gt = findTagEnd(xml, lt);
    if (gt < 0) break;
    const raw = xml.slice(lt + 1, gt);
    i = gt + 1;
    if (!raw || raw[0] === "!" || raw[0] === "?") continue;
    if (raw[0] === "/") {
      const name = raw.slice(1).trim();
      if (name === "w:p") finish();
      continue;
    }
    const selfClosing = /\/\s*$/.test(raw);
    const body = selfClosing ? raw.replace(/\/\s*$/, "") : raw;
    const space = body.search(/\s/);
    const tag = space < 0 ? body : body.slice(0, space);
    const attrs = space < 0 ? "" : body.slice(space + 1);
    if (tag === "w:p") {
      if (selfClosing) finish();
      else {
        finish();
        inParagraph = true;
      }
      continue;
    }
    if (!inParagraph) {
      if (
        !selfClosing &&
        ["w:drawing", "w:pict", "w:object", "w:del", "w:moveFrom"].includes(tag)
      )
        i = skipElement(xml, i, tag);
      continue;
    }
    if (tag === "w:pStyle") {
      const value = xmlAttr(attrs, "w:val");
      if (value) styleId = value;
      continue;
    }
    if (tag === "w:outlineLvl") {
      const value = Number(xmlAttr(attrs, "w:val"));
      if (Number.isInteger(value) && value >= 0 && value <= 8) outline = value;
      continue;
    }
    if (tag === "w:t") {
      if (selfClosing) continue;
      const end = xml.indexOf("</w:t>", i);
      if (end < 0) {
        i = xml.length;
        continue;
      }
      text += decodeEntities(xml.slice(i, end));
      i = end + 6;
      continue;
    }
    if (tag === "w:tab") {
      text += "\t";
      continue;
    }
    if (tag === "w:br" || tag === "w:cr") {
      text += "\n";
      continue;
    }
    if (tag === "w:noBreakHyphen") {
      text += "-";
      continue;
    }
    if (
      !selfClosing &&
      ["w:drawing", "w:pict", "w:object", "w:del", "w:moveFrom"].includes(tag)
    )
      i = skipElement(xml, i, tag);
  }
  finish();
  return blocks;
}
async function readDocx(buffer) {
  const dv = new DataView(buffer),
    bytes = new Uint8Array(buffer),
    decoder = new TextDecoder(),
    entries = new Map();
  if (bytes.length > LIMITS.file) throw Error("文件超过 32 MiB 上限。");
  let tail = bytes.length - 22;
  for (; tail >= Math.max(0, bytes.length - 65557); tail--) {
    if (dv.getUint32(tail, true) === 0x06054b50) break;
  }
  if (tail < 0 || dv.getUint32(tail, true) !== 0x06054b50)
    throw Error("Word 文档容器损坏。");
  let pos = dv.getUint32(tail + 16, true);
  const count = dv.getUint16(tail + 10, true);
  const countError =
    count === 0xffff
      ? "文档内部文件数量超过导入上限。"
      : docxBudget({ count });
  if (countError) throw Error(countError);
  for (let i = 0; i < count; i++) {
    if (pos + 46 > bytes.length || dv.getUint32(pos, true) !== 0x02014b50)
      throw Error("无法读取 Word 文档目录。");
    const nl = dv.getUint16(pos + 28, true),
      ex = dv.getUint16(pos + 30, true),
      cm = dv.getUint16(pos + 32, true);
    entries.set(decoder.decode(bytes.slice(pos + 46, pos + 46 + nl)), {
      off: dv.getUint32(pos + 42, true),
      size: dv.getUint32(pos + 20, true),
      len: dv.getUint32(pos + 24, true),
      crc: dv.getUint32(pos + 16, true),
      method: dv.getUint16(pos + 10, true),
      flag: dv.getUint16(pos + 8, true),
    });
    pos += 46 + nl + ex + cm;
  }
  let total = 0;
  async function read(path, required = true) {
    const e = entries.get(path);
    if (!e) {
      if (required) throw Error("缺少 Word 正文文件。");
      return "";
    }
    if (e.flag & 1) throw Error("这个 Word 文档含加密内容。");
    const budgetError = docxBudget({ size: e.len, total });
    if (budgetError) throw Error(budgetError);
    if (e.off + 30 > bytes.length) throw Error("Word 文档数据损坏。");
    const start =
      e.off +
      30 +
      dv.getUint16(e.off + 26, true) +
      dv.getUint16(e.off + 28, true);
    if (start + e.size > bytes.length) throw Error("Word 文档数据损坏。");
    let data = bytes.subarray(start, start + e.size);
    if (e.method === 8) {
      const stream = new Blob([data])
          .stream()
          .pipeThrough(new DecompressionStream("deflate-raw"))
          .getReader(),
        chunks = [];
      let n = 0;
      while (true) {
        const r = await stream.read();
        if (r.done) break;
        n += r.value.length;
        if (n > e.len) {
          await stream.cancel();
          throw Error("章节大小异常。");
        }
        chunks.push(r.value);
      }
      data = new Uint8Array(await new Blob(chunks).arrayBuffer());
    } else if (e.method !== 0) throw Error("当前不支持这种压缩方式。");
    if (data.length !== e.len) throw Error("章节长度异常。");
    let crc = -1;
    for (const byte of data) crc = crcTable[(crc ^ byte) & 255] ^ (crc >>> 8);
    if (~crc >>> 0 !== e.crc) throw Error("Word 文档校验失败，文件可能已损坏。");
    total += data.length;
    return decoder.decode(data);
  }
  const styles = parseDocxStyles(await read("word/styles.xml", false));
  const blocks = docxBlocks(await read("word/document.xml"), styles);
  const { text, headings } = assembleBlocks(blocks);
  const core = await read("docProps/core.xml", false);
  const coreTitle = /<dc:title\b[^>]*>([\s\S]*?)<\/dc:title>/.exec(core);
  const metaTitle = coreTitle
    ? decodeEntities(coreTitle[1].replace(/<[^>]*>/g, " "))
        .replace(/\s+/g, " ")
        .trim()
        .slice(0, 120)
    : "";
  const firstH1 = headings.find((item) => item.level === 1)?.title;
  return {
    title: metaTitle || firstH1 || "",
    text,
    chapters: chaptersFromHeadings(text, headings),
  };
}
export async function parseBook(file) {
  if (!/\.(epub|txt|md|html?|docx)$/i.test(file.name))
    throw Error(
      "请选择 EPUB 或 TXT、Markdown（.md）、HTML（.html/.htm）、Word（.docx）文件。",
    );
  if (!file.size) throw Error("这个文件是空的。");
  if (file.size > LIMITS.file)
    throw Error(
      "文件超过 32 MiB 上限（" + (file.size / 1024 / 1024).toFixed(1) + " MiB）。",
    );
  const bytes = await file.arrayBuffer();
  const hash = await crypto.subtle.digest("SHA-256", bytes);
  const id = Array.from(new Uint8Array(hash), (n) =>
    n.toString(16).padStart(2, "0"),
  ).join("");
  let data;
  try {
    if (/\.epub$/i.test(file.name)) data = await readEpub(bytes);
    else if (/\.docx$/i.test(file.name)) data = await readDocx(bytes);
    else if (/\.md$/i.test(file.name)) data = readMarkdown(decodeText(bytes));
    else if (/\.html?$/i.test(file.name)) data = readHtml(decodeText(bytes));
    else data = { text: decodeText(bytes) };
  } catch (e) {
    throw Error(
      /[\u4e00-\u9fff]/.test(e.message)
        ? e.message
        : "无法解析，请检查文件是否完整及编码是否正确。",
    );
  }
  const text = normalizeText(data.text);
  if (!text || text.includes("\0"))
    throw Error("未找到有效正文。请使用文字版电子书。");
  const chapters =
    Array.isArray(data.chapters) && data.chapters.length
      ? data.chapters
      : chaptersFromText(text);
  return {
    id,
    title: (data.title || file.name.replace(/\.[^.]+$/, "") || "未命名").slice(
      0,
      120,
    ),
    text,
    chapters,
  };
}
async function readEpub(buffer) {
  const dv = new DataView(buffer),
    bytes = new Uint8Array(buffer),
    decoder = new TextDecoder(),
    entries = new Map();
  if (bytes.length > LIMITS.file) throw Error("文件超过 32 MiB 上限。");
  let tail = bytes.length - 22;
  for (; tail >= Math.max(0, bytes.length - 65557); tail--) {
    if (dv.getUint32(tail, true) === 0x06054b50) break;
  }
  if (tail < 0 || dv.getUint32(tail, true) !== 0x06054b50)
    throw Error("电子书容器损坏。");
  let pos = dv.getUint32(tail + 16, true);
  const count = dv.getUint16(tail + 10, true);
  // 0xFFFF 表示目录项数溢出到 ZIP64，按超限处理。
  const countError =
    count === 0xffff ? "此书资源数量超过导入上限。" : epubBudget({ count });
  if (countError) throw Error(countError);
  for (let i = 0; i < count; i++) {
    if (dv.getUint32(pos, true) !== 0x02014b50)
      throw Error("无法读取电子书目录。");
    const nl = dv.getUint16(pos + 28, true),
      ex = dv.getUint16(pos + 30, true),
      cm = dv.getUint16(pos + 32, true);
    entries.set(decoder.decode(bytes.slice(pos + 46, pos + 46 + nl)), {
      off: dv.getUint32(pos + 42, true),
      size: dv.getUint32(pos + 20, true),
      len: dv.getUint32(pos + 24, true),
      crc: dv.getUint32(pos + 16, true),
      method: dv.getUint16(pos + 10, true),
      flag: dv.getUint16(pos + 8, true),
    });
    pos += 46 + nl + ex + cm;
  }
  let total = 0;
  async function read(path) {
    const e = entries.get(path);
    if (!e) throw Error("缺少电子书章节文件。");
    if (e.flag & 1) throw Error("这本书含加密章节。");
    const budgetError = epubBudget({ size: e.len, total });
    if (budgetError) throw Error(budgetError);
    const start =
      e.off +
      30 +
      dv.getUint16(e.off + 26, true) +
      dv.getUint16(e.off + 28, true);
    if (start + e.size > bytes.length) throw Error("章节数据损坏。");
    let data = bytes.subarray(start, start + e.size);
    if (e.method === 8) {
      const stream = new Blob([data])
          .stream()
          .pipeThrough(new DecompressionStream("deflate-raw"))
          .getReader(),
        chunks = [];
      let n = 0;
      while (true) {
        const r = await stream.read();
        if (r.done) break;
        n += r.value.length;
        if (n > e.len) {
          await stream.cancel();
          throw Error("章节大小异常。");
        }
        chunks.push(r.value);
      }
      data = new Uint8Array(await new Blob(chunks).arrayBuffer());
    } else if (e.method !== 0) throw Error("当前不支持这种压缩方式。");
    if (data.length !== e.len) throw Error("章节长度异常。");
    let crc = -1;
    for (const byte of data) crc = crcTable[(crc ^ byte) & 255] ^ (crc >>> 8);
    if (~crc >>> 0 !== e.crc) throw Error("章节校验失败，文件可能已损坏。");
    total += data.length;
    return decoder.decode(data);
  }
  const xml = (s) => {
    const d = new DOMParser().parseFromString(s, "application/xml");
    if (d.querySelector("parsererror")) throw Error("书内 XML 格式有误。");
    return d;
  };
  const encrypted = new Set();
  if (entries.has("META-INF/encryption.xml")) {
    const manifest = xml(await read("META-INF/encryption.xml"));
    for (const ref of manifest.getElementsByTagNameNS("*", "CipherReference"))
      encrypted.add(decodeURIComponent(ref.getAttribute("URI") || ""));
  }
  const opf = xml(await read("META-INF/container.xml"))
    .getElementsByTagNameNS("*", "rootfile")[0]
    ?.getAttribute("full-path");
  if (!opf) throw Error("没有找到 EPUB 的书目。");
  const doc = xml(await read(opf)),
    byId = new Map(
      [...doc.getElementsByTagNameNS("*", "item")].map((n) => [
        n.getAttribute("id"),
        n,
      ]),
    );
  // 目录条目：EPUB3 取 properties="nav" 的导航文件，EPUB2 取 NCX；
  // 条目只用于给书脊上的每一页配标题，正文顺序始终以书脊为准。
  const tocTitles = new Map();
  const base = new URL(opf, "https://local.invalid/");
  const items = [...doc.getElementsByTagNameNS("*", "item")];
  const navItem = items.find((n) =>
    (n.getAttribute("properties") || "").split(/\s+/).includes("nav"),
  );
  const ncxItem = items.find(
    (n) => n.getAttribute("media-type") === "application/x-dtbncx+xml",
  );
  const tocItem = navItem || ncxItem;
  if (tocItem) {
    try {
      const url = new URL(tocItem.getAttribute("href") || "", base);
      if (url.origin === "https://local.invalid") {
        const path = decodeURIComponent(url.pathname.slice(1));
        if (entries.has(path)) {
          const markup = await read(path);
          const parsed = new DOMParser().parseFromString(markup, "application/xml");
          const toc = parsed.querySelector("parsererror")
            ? new DOMParser().parseFromString(markup, "text/html")
            : parsed;
          const base2 = new URL(path, "https://local.invalid/");
          const link = (title, href) => {
            const name = String(title ?? "").replace(/\s+/g, " ").trim().slice(0, 60);
            if (!name || !href || href.startsWith("#")) return;
            let target;
            try {
              target = new URL(href, base2);
            } catch {
              return;
            }
            if (target.origin !== "https://local.invalid") return;
            const file = decodeURIComponent(target.pathname.slice(1));
            if (!tocTitles.has(file)) tocTitles.set(file, name);
          };
          for (const a of toc.querySelectorAll("a[href]"))
            link(a.textContent, a.getAttribute("href"));
          for (const point of toc.querySelectorAll("navpoint, navPoint")) {
            const label = point.querySelector("navlabel, navLabel");
            const content = point.querySelector("content");
            if (content) link(label?.textContent, content.getAttribute("src"));
          }
        }
      }
    } catch {
      // 目录文件损坏不影响正文导入；章节标题会退回页内标题或篇幅分段。
    }
  }
  const pages = [];
  for (const ref of doc.getElementsByTagNameNS("*", "itemref")) {
    const it = byId.get(ref.getAttribute("idref"));
    if (!it) throw Error("目录指向了缺失的章节。");
    if (
      !["application/xhtml+xml", "text/html"].includes(
        it.getAttribute("media-type"),
      )
    )
      continue;
    const url = new URL(it.getAttribute("href"), base);
    if (url.origin !== "https://local.invalid") continue;
    const filename = decodeURIComponent(url.pathname.slice(1));
    if (encrypted.has(filename)) throw Error("暂不支持带 DRM 的加密章节。");
    const markup = await read(filename);
    const template = document.createElement("template");
    template.innerHTML = markup;
    const body = template.content;
    const heading = (body.querySelector("h1,h2,h3,h4")?.textContent || "")
      .replace(/\s+/g, " ")
      .trim()
      .slice(0, 60);
    for (const n of body.querySelectorAll(
      "script,style,svg,head,title,iframe,noscript",
    ))
      n.remove();
    for (const n of body.querySelectorAll(
      "p,div,h1,h2,h3,h4,h5,h6,li,br,tr,blockquote",
    ))
      n.after(document.createTextNode("\n"));
    pages.push({ title: tocTitles.get(filename) || heading, text: body.textContent });
  }
  const content = epubContent(pages);
  return {
    title: doc.getElementsByTagNameNS("*", "title")[0]?.textContent.trim(),
    text: content.text,
    chapters: content.chapters,
  };
}
