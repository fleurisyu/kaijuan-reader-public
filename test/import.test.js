import { test } from "node:test";
import assert from "node:assert/strict";
import { deflateRawSync } from "node:zlib";
import {
  LIMITS,
  decodeText,
  epubBudget,
  parseBook,
  readHtml,
  readMarkdown,
} from "../public/import.js";

const txt = (bytes, name) => new File([bytes], name);
const docxCrcTable = Array.from({ length: 256 }, (_, value) => {
  for (let i = 0; i < 8; i++)
    value = value & 1 ? 0xedb88320 ^ (value >>> 1) : value >>> 1;
  return value;
});
function crc32(buffer) {
  let crc = -1;
  for (const byte of buffer) crc = docxCrcTable[(crc ^ byte) & 255] ^ (crc >>> 8);
  return ~crc >>> 0;
}
function makeDocx(entries) {
  const locals = [];
  const centrals = [];
  let offset = 0;
  for (const entry of entries) {
    const name = Buffer.from(entry.name, "utf8");
    const raw = Buffer.isBuffer(entry.data)
      ? entry.data
      : Buffer.from(entry.data, "utf8");
    const method = entry.deflate ? 8 : 0;
    const data = method ? deflateRawSync(raw) : raw;
    const crc = crc32(raw);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(0x0800, 6);
    local.writeUInt16LE(method, 8);
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(data.length, 18);
    local.writeUInt32LE(raw.length, 22);
    local.writeUInt16LE(name.length, 26);
    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(20, 4);
    central.writeUInt16LE(20, 6);
    central.writeUInt16LE(0x0800, 8);
    central.writeUInt16LE(method, 10);
    central.writeUInt32LE(crc, 16);
    central.writeUInt32LE(data.length, 20);
    central.writeUInt32LE(raw.length, 24);
    central.writeUInt16LE(name.length, 28);
    central.writeUInt32LE(offset, 42);
    locals.push(local, name, data);
    centrals.push(central, name);
    offset += 30 + name.length + data.length;
  }
  const directory = Buffer.concat(centrals);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(entries.length, 8);
  end.writeUInt16LE(entries.length, 10);
  end.writeUInt32LE(directory.length, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, directory, end]);
}
const docxStylesXml = `<?xml version="1.0" encoding="UTF-8"?>
<w:styles xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
<w:style w:type="paragraph" w:styleId="Normal"><w:name w:val="Normal"/></w:style>
<w:style w:type="paragraph" w:styleId="1"><w:name w:val="heading 1"/><w:basedOn w:val="Normal"/></w:style>
<w:style w:type="paragraph" w:styleId="Heading2"><w:name w:val="heading 2"/></w:style>
</w:styles>`;
const docxCoreXml = `<?xml version="1.0" encoding="UTF-8"?>
<cp:coreProperties xmlns:cp="http://schemas.openxmlformats.org/package/2006/metadata/core-properties" xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:title>雨夜手记</dc:title></cp:coreProperties>`;
const docxBodyXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>
<w:p><w:pPr><w:pStyle w:val="Normal"/></w:pPr><w:r><w:t>序言：一盏灯照在窗上。</w:t></w:r></w:p>
<w:p><w:pPr><w:pStyle w:val="1"/></w:pPr><w:r><w:t>第一章 潮声</w:t></w:r></w:p>
<w:p><w:r><w:t xml:space="preserve">她把伞靠在门外，</w:t></w:r><w:r><w:rPr><w:b/></w:rPr><w:t>雨声像一封迟到的信。</w:t></w:r><w:br/><w:r><w:t>第二行</w:t></w:r></w:p>
<w:p><w:r><w:t>前</w:t><w:tab/><w:t>后</w:t></w:r></w:p>
<w:p><w:r><w:drawing><w:txbxContent><w:p><w:r><w:t>图片里的文字</w:t></w:r></w:p></w:txbxContent></w:drawing></w:r></w:p>
<w:tbl><w:tr><w:tc><w:p><w:r><w:t>表格甲</w:t></w:r></w:p></w:tc><w:tc><w:p><w:r><w:t>表格乙</w:t></w:r></w:p></w:tc></w:tr></w:tbl>
<w:p><w:pPr><w:pStyle w:val="Heading2"/></w:pPr><w:r><w:t>第二章 归途 &amp; 尾声</w:t></w:r></w:p>
<w:p><w:r><w:t>她收起伞。</w:t></w:r></w:p>
<w:p><w:r><w:t>   </w:t></w:r></w:p>
</w:body></w:document>`;
function docxBuffer({ body = docxBodyXml, styles = docxStylesXml, core = docxCoreXml } = {}) {
  const entries = [{ name: "word/document.xml", data: body, deflate: true }];
  if (styles) entries.push({ name: "word/styles.xml", data: styles });
  if (core) entries.push({ name: "docProps/core.xml", data: core });
  return makeDocx(entries);
}

test("TXT 同时支持 UTF-8、BOM UTF-16 与 GB18030", async () => {
  const source = "第一章 雨夜";
  const utf8 = await parseBook(txt(Buffer.from(source, "utf8"), "utf8.txt"));
  assert.equal(utf8.text, source);

  const le = await parseBook(
    txt(
      Buffer.concat([
        Buffer.from([0xff, 0xfe]),
        Buffer.from(source, "utf16le"),
      ]),
      "utf16.txt",
    ),
  );
  assert.equal(le.text, source);

  const be = Buffer.from(source, "utf16le");
  for (let i = 0; i < be.length; i += 2) {
    const first = be[i];
    be[i] = be[i + 1];
    be[i + 1] = first;
  }
  const big = await parseBook(
    txt(Buffer.concat([Buffer.from([0xfe, 0xff]), be]), "utf16be.txt"),
  );
  assert.equal(big.text, source);

  // GBK/GB18030 的「第一章 雨夜」
  const gb = Buffer.from([
    0xb5, 0xda, 0xd2, 0xbb, 0xd5, 0xc2, 0x20, 0xd3, 0xea, 0xd2, 0xb9,
  ]);
  const gbBook = await parseBook(txt(gb, "gb18030.txt"));
  assert.equal(gbBook.text, source);
  assert.equal(decodeText(gb.buffer.slice(gb.byteOffset, gb.byteOffset + gb.length)), source);
});

test("单本上限严格按 32 MiB 判定，超出即拒绝且不读正文", async () => {
  await assert.rejects(
    parseBook(txt(new Uint8Array(LIMITS.file + 1), "超限.txt")),
    /32 MiB/,
  );
  const exact = await parseBook(
    txt(Buffer.alloc(LIMITS.file, 0x61), "刚好.txt"),
  );
  assert.equal(exact.text.length, LIMITS.file);
  await assert.rejects(parseBook(txt([], "空.txt")), /空的/);
  await assert.rejects(parseBook(txt(["x"], "书.pdf")), /EPUB 或 TXT/);
});

test("EPUB 项数 12,000、单项 8 MiB 与累计 32 MiB 的边界", () => {
  assert.equal(epubBudget({ count: LIMITS.entries }), "");
  assert.match(epubBudget({ count: LIMITS.entries + 1 }), /资源数量/);
  assert.equal(epubBudget({ size: LIMITS.entry }), "");
  assert.match(epubBudget({ size: LIMITS.entry + 1 }), /单项章节/);
  const room = LIMITS.text - LIMITS.entry;
  assert.equal(epubBudget({ size: LIMITS.entry, total: room }), "");
  assert.match(epubBudget({ size: LIMITS.entry, total: room + 1 }), /累计/);
});

test("同名不同内容独立入库，改名后同一内容仍回到原书", async () => {
  const first = await parseBook(txt(["甲书正文"], "同名.txt"));
  const second = await parseBook(txt(["乙书正文"], "同名.txt"));
  assert.equal(first.title, second.title);
  assert.notEqual(first.id, second.id);

  const renamed = await parseBook(txt(["甲书正文"], "改过的名字.txt"));
  assert.equal(renamed.id, first.id);
  assert.equal(renamed.title, "改过的名字");
});

test("正文含空字符时按无效正文拒绝，不产生空书", async () => {
  await assert.rejects(parseBook(txt(["有效\0无效"], "夹空.txt")), /有效正文/);
});

test("Markdown 去掉标记语法、保留段落，并按标题层级生成章节", () => {
  const source = [
    "# 雨夜手记",
    "",
    "开篇 **加粗** 与 *斜体*，还有[链接](https://example.com)与 `代码`。",
    "硬换行接着写。",
    "",
    "## 第一章 潮声",
    "",
    "她把伞靠在门外。",
    "",
    "> 引用里的话。",
    "",
    "- 列表甲",
    "- 列表乙",
    "",
    "```js",
    "# 代码里的井号不是标题",
    "const a = 1;",
    "```",
    "",
    "### 小节",
    "",
    "正文收束。",
  ].join("\n");
  const book = readMarkdown(source);
  assert.equal(book.title, "雨夜手记");
  assert.equal(
    book.text,
    [
      "雨夜手记",
      "开篇 加粗 与 斜体，还有链接与 代码。硬换行接着写。",
      "第一章 潮声",
      "她把伞靠在门外。",
      "引用里的话。",
      "列表甲",
      "列表乙",
      "# 代码里的井号不是标题\nconst a = 1;",
      "小节",
      "正文收束。",
    ].join("\n\n"),
  );
  assert.deepEqual(
    book.chapters.map((item) => item.title),
    ["雨夜手记", "第一章 潮声", "小节"],
  );
  for (const chapter of book.chapters) {
    assert.equal(
      book.text.slice(chapter.start, chapter.start + chapter.title.length),
      chapter.title,
    );
  }
});

test("Markdown 支持 Setext 标题、front matter 与无标题时的篇幅分段", () => {
  const setext = readMarkdown(
    "---\ntitle: 潮声\n---\n\n第一章 雨夜\n==========\n\n正文一。\n\n第二章 归途\n----------\n\n正文二。",
  );
  assert.equal(setext.title, "潮声");
  assert.deepEqual(
    setext.chapters.map((item) => item.title),
    ["第一章 雨夜", "第二章 归途"],
  );
  assert.equal(setext.text.indexOf("第一章 雨夜"), setext.chapters[0].start);
  assert.equal(setext.text.indexOf("第二章 归途"), setext.chapters[1].start);

  const long = readMarkdown("雨".repeat(25000));
  assert.equal(long.chapters.length, 4);
  assert.equal(long.chapters[0].title, "第 1 段");
  assert.equal(long.chapters[0].start, 0);
});

test("HTML 剔除样式与脚本，保留段落与标题并生成章节", () => {
  const source = `<!doctype html>
<html><head>
  <title>潮声 &amp; 归途</title>
  <style>p { color: red }</style>
  <script>var fake = "<h1>脚本里的标题</h1>";</script>
</head><body>
  <!-- 注释 -->
  <h1>潮声</h1>
  <p>她把<strong>伞</strong>靠在门外。<br>第二行</p>
  <h2>第一章 &ldquo;雨&rdquo;</h2>
  <div>段落&nbsp;甲</div>
  <ul><li>列表一</li><li>列表二</li></ul>
  <h2>第二章 归途</h2>
  <p>她收起伞。</p>
  <script>alert(1)</script>
  <noscript>不应出现</noscript>
</body></html>`;
  const book = readHtml(source);
  assert.equal(book.title, "潮声 & 归途");
  assert.equal(
    book.text,
    "潮声\n\n她把伞靠在门外。\n第二行\n\n第一章 “雨”\n\n段落 甲\n\n列表一\n\n列表二\n\n第二章 归途\n\n她收起伞。",
  );
  for (const hidden of ["color: red", "alert(1)", "脚本里的标题", "注释", "不应出现"]) {
    assert.equal(book.text.includes(hidden), false, hidden);
  }
  assert.deepEqual(
    book.chapters.map((item) => item.title),
    ["潮声", "第一章 “雨”", "第二章 归途"],
  );
  for (const chapter of book.chapters) {
    assert.equal(
      book.text.slice(chapter.start, chapter.start + chapter.title.length),
      chapter.title,
    );
  }
});

test("HTML 无标题时退回文本切分，未闭合标签也能得到正文", () => {
  const book = readHtml("<p>第一章 起点<p>正文一。<p>第二章 转折<p>正文二。");
  assert.equal(book.text, "第一章 起点\n\n正文一。\n\n第二章 转折\n\n正文二。");
  assert.deepEqual(
    book.chapters.map((item) => item.title),
    ["第一章 起点", "第二章 转折"],
  );
  const bare = readHtml("<div>只有一段正文</div>");
  assert.deepEqual(bare.chapters, [{ title: "正文", start: 0 }]);
});

test("MD、HTML、HTM 走同一导入入口：去重、标题与失败不留空书", async () => {
  const md = "# 雨夜\n\n## 第一章\n\n正文一。\n\n## 第二章\n\n正文二。";
  const first = await parseBook(txt(Buffer.from(md, "utf8"), "样书.md"));
  assert.equal(first.title, "雨夜");
  assert.equal(
    first.text.slice(first.chapters[0].start, first.chapters[0].start + 2),
    "雨夜",
  );
  const same = await parseBook(txt(Buffer.from(md, "utf8"), "改名.md"));
  assert.equal(same.id, first.id);
  const other = await parseBook(txt(Buffer.from(md + " ", "utf8"), "样书.md"));
  assert.notEqual(other.id, first.id);

  const html = "<html><head><title>潮声</title></head><body><h1>第一章</h1><p>正文一。</p><h1>第二章</h1><p>正文二。</p></body></html>";
  const htm = await parseBook(txt(Buffer.from(html, "utf8"), "样书.htm"));
  const upper = await parseBook(txt(Buffer.from(html, "utf8"), "样书.HTML"));
  assert.equal(htm.id, upper.id);
  assert.equal(htm.title, "潮声");
  assert.deepEqual(
    htm.chapters.map((item) => item.title),
    ["第一章", "第二章"],
  );
  assert.equal(htm.text.indexOf("第二章"), htm.chapters[1].start);

  await assert.rejects(
    parseBook(txt(Buffer.from("<html><style>p{color:red}</style><script>alert(1)</script></html>", "utf8"), "空壳.html")),
    /未找到有效正文/,
  );
  await assert.rejects(
    parseBook(txt(Buffer.from("---\n\n---\n\n   ", "utf8"), "空壳.md")),
    /未找到有效正文/,
  );
  await assert.rejects(parseBook(txt([], "空.md")), /空的/);
  await assert.rejects(
    parseBook(txt(new Uint8Array(LIMITS.file + 1), "超限.md")),
    /32 MiB/,
  );
  await assert.rejects(parseBook(txt(["x"], "书.markdown")), /EPUB 或 TXT/);
});

test("DOCX 按段落顺序解析，样式标题层级生成章节，表格保序、图片跳过", async () => {
  const book = await parseBook(txt(docxBuffer(), "雨夜手记.docx"));
  assert.equal(book.title, "雨夜手记");
  assert.equal(
    book.text,
    [
      "序言：一盏灯照在窗上。",
      "第一章 潮声",
      "她把伞靠在门外，雨声像一封迟到的信。\n第二行",
      "前\t后",
      "表格甲",
      "表格乙",
      "第二章 归途 & 尾声",
      "她收起伞。",
    ].join("\n\n"),
  );
  assert.equal(book.text.includes("图片里的文字"), false);
  assert.deepEqual(
    book.chapters.map((item) => item.title),
    ["开篇", "第一章 潮声", "第二章 归途 & 尾声"],
  );
  for (const chapter of book.chapters) {
    if (chapter.title === "开篇") continue;
    assert.equal(
      book.text.slice(chapter.start, chapter.start + chapter.title.length),
      chapter.title,
    );
  }
  assert.equal(book.chapters[1].start, book.text.indexOf("第一章 潮声"));
  assert.equal(book.chapters[2].start, book.text.indexOf("第二章 归途 & 尾声"));
});

test("DOCX 无 styles.xml 时按样式名直判标题，书名回退首标题，并支持去重", async () => {
  const body = `<?xml version="1.0" encoding="UTF-8"?>
<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>
<w:p><w:pPr><w:pStyle w:val="Heading1"/></w:pPr><w:r><w:t>第一章 起点</w:t></w:r></w:p>
<w:p><w:r><w:t>正文一。</w:t></w:r></w:p>
<w:p><w:pPr><w:outlineLvl w:val="1"/></w:pPr><w:r><w:t>第二节</w:t></w:r></w:p>
<w:p><w:r><w:t>正文二。</w:t></w:r></w:p>
</w:body></w:document>`;
  const buffer = docxBuffer({ body, styles: "", core: "" });
  const first = await parseBook(txt(buffer, "样书.docx"));
  assert.equal(first.title, "第一章 起点");
  assert.deepEqual(
    first.chapters.map((item) => item.title),
    ["第一章 起点", "第二节"],
  );
  assert.equal(first.chapters[1].start, first.text.indexOf("第二节"));
  const renamed = await parseBook(txt(buffer, "改过名.docx"));
  assert.equal(renamed.id, first.id);
  const other = await parseBook(txt(docxBuffer({ body: body + " " }), "样书.docx"));
  assert.notEqual(other.id, first.id);
});

test("DOCX 损坏、缺少正文或空正文都拒绝，不产生空书", async () => {
  await assert.rejects(
    parseBook(txt(Buffer.from("这不是 zip"), "损坏.docx")),
    /容器损坏/,
  );
  const missing = makeDocx([{ name: "word/styles.xml", data: docxStylesXml }]);
  await assert.rejects(
    parseBook(txt(missing, "缺正文.docx")),
    /缺少 Word 正文文件/,
  );
  const emptyBody = `<?xml version="1.0"?><w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p><w:r><w:drawing><w:pict><w:t>图片</w:t></w:pict></w:drawing></w:r></w:p><w:p><w:r><w:t>   </w:t></w:r></w:p></w:body></w:document>`;
  await assert.rejects(
    parseBook(txt(docxBuffer({ body: emptyBody, styles: "", core: "" }), "空.docx")),
    /未找到有效正文/,
  );
  await assert.rejects(parseBook(txt(["x"], "旧版.doc")), /EPUB 或 TXT/);
});
