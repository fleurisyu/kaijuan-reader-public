import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { byAdded, sideTags, listTags, coverTags } from "../public/tabs.js";
import { themesBackVisible, overlappingLayer } from "../public/ui-polish.js";

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const read = (...parts) => fs.readFileSync(path.join(root, ...parts), "utf8");
const app = read("public", "app.js");
const css = read("public", "style.css");
const html = read("public", "index.html");

const tag = (index, extras = {}) => ({
  id: "tag-" + index,
  name: "签" + index,
  start: 500 - index * 10,
  created: 1000 + index,
  usedAt: 1000 + index,
  ...extras,
});

test("先加入的彩签排在后加入的上面", () => {
  const tags = [tag(3), tag(0), tag(2), tag(1)];
  assert.deepEqual([...tags].sort(byAdded).map((t) => t.id),
    ["tag-0", "tag-1", "tag-2", "tag-3"]);
  // 原文位置与加入顺序相反时，以加入顺序为准
  assert.deepEqual(listTags(tags).filter((t) => !t.unlocated).sort(byAdded).map((t) => t.start),
    [500, 490, 480, 470]);
  assert.ok((byAdded({ created: 1 }, { created: 2 })) < 0);
  assert.ok((byAdded({}, { created: 2 })) < 0);
});

test("叠放视图平铺彩签也按加入顺序自上而下", () => {
  // 原文位置与加入顺序相反：以加入顺序为准，先加入的更靠上
  const tags = [tag(0), tag(1), tag(2)];
  const view = coverTags(tags);
  assert.equal(view.mode, "flat");
  assert.deepEqual(view.items.map((item) => item.tag.id), ["tag-0", "tag-1", "tag-2"]);
  assert.ok(view.items.every((item, i, all) => !i || item.top > all[i - 1].top));
});

test("右侧首枚是空白占位，不占正式彩签名额", () => {
  const view = sideTags([tag(0), tag(1), tag(2), tag(3), tag(4)], 3);
  assert.equal(view.items.length, 3);
  assert.equal(view.total, 5, "总数仍是 5 枚正式彩签");
  assert.equal(view.label, "5");
  assert.match(app, /"tag tagPlaceholder"/);
  assert.match(app, /sideTags\(tags, 3\)/);
  assert.match(app, /blank\.style\.top = "0%"/);
  assert.match(css, /#ribbons \.tagPlaceholder/);
});

test("全部笔记本页的返回阅读入口按来源显示", () => {
  assert.equal(themesBackVisible({ fromReader: true, page: "themes" }), true);
  assert.equal(themesBackVisible({ fromReader: false, page: "themes" }), false);
  assert.equal(themesBackVisible({ fromReader: true, page: "reader" }), false);
  assert.match(html, /id="themesBack" hidden/);
  assert.match(app, /\$\("drawerAll"\)\.onclick = \(\) => openThemes\(true\)/);
  assert.match(app, /if \(\$\("reader"\)\.hidden\) return openThemes\(false\)/);
  assert.match(app, /\$\("themesBack"\)\.onclick/);
});

test("A：已有勾画不再被翻页点击吞掉，翻页带用纯几何函数判断", () => {
  assert.match(app, /\.tagStack, \.mark, \.translation/);
  assert.match(app, /turnZoneGeometry\(\{/);
  assert.match(app, /verticalTurn\(event\.clientY, desk\)/);
});

test("B：两层切换键等大同行，选中用加深底色，AI 记录不再显示说明小字", () => {
  assert.match(app, /"layerSwitch"/);
  assert.match(app, /"AI 记录", \(\) => switchToAi\(m\)/);
  assert.match(app, /"批注", \(\) => switchToPen\(m\)/);
  assert.match(app, /tool: "pen",/);
  assert.match(css, /#aside \.layerTab \{[\s\S]*?flex: 1 1 0/);
  assert.match(css, /#aside \.layerTab\.current \{[\s\S]*?background: #8a7047/);
  assert.doesNotMatch(app, /已划亮，原文未发送/);
  assert.doesNotMatch(app, /提问后才会发送选段/);
  assert.doesNotMatch(app, /旧版荧光笔笔记，仅保留展示/);
});

test("B② 只单向自动补钢笔层：切回 AI 记录绝不新建荧光勾画", () => {
  const pen = { id: "p", tool: "pen", start: 10, end: 20 };
  const marker = { id: "m", tool: "marker", start: 12, end: 18 };
  assert.equal(overlappingLayer(pen, [pen, marker], "marker"), marker);
  assert.equal(overlappingLayer(pen, [pen], "marker"), null);
  assert.equal(overlappingLayer(marker, [pen, marker], "pen"), pen);
  // 只有钢笔层时 AI 记录键不可点，不会出现凭空多出的荧光层
  assert.match(app, /aiTab\.disabled = !overlappingLayer\(m, marks, "marker"\)/);
  assert.match(app, /function switchToAi\(m\) \{[\s\S]*?if \(same\) annotate\(same\)/);
  assert.doesNotMatch(app, /tool: wanted|switchLayer/);
  assert.doesNotMatch(app, /switchToAi[\s\S]{0,200}db\.addEntry/);
});

test("C：两处橡皮弹窗都用「AI 使用记录」，不再写「所有 AI 记录都会保留」", () => {
  assert.match(app, /另一层勾画与 AI 使用记录都会保留/);
  assert.match(read("public", "notes.js"), /荧光高亮与 AI 使用记录都会保留/);
  assert.equal((app.match(/所有 AI 记录都会保留/g) ?? []).length, 0);
  assert.equal((read("public", "notes.js").match(/所有 AI 记录都会保留/g) ?? []).length, 0);
  // 荧光分支的条数提示保持原样
  assert.match(read("public", "notes.js"), /" 条 AI 记录会保留，仍可从「笔记」查到。"/);
});

test("D：书签弹窗文案与按钮：书签所在页、无外框、颜色区分", () => {
  assert.match(app, /"书签所在页"/);
  assert.match(app, /locationLabel\(chapterLabel/);
  assert.match(app, /"bookmarkRemove bookmarkOption"/);
  assert.match(app, /\n      "bookmarkOption",/);
  assert.match(css, /\.bookmarkActions \.bookmarkOption \{[\s\S]*?border: 0/);
  assert.match(css, /\.bookmarkRemove \{ color: #873e2b; \}/);
});

test("E：导出笔记本在同行最右侧，沿用已有导出函数", () => {
  assert.match(app, /"secondary nbExport"/);
  assert.match(app, /\(\) => exportNotebook\(notebook\)/);
  assert.match(app, /row\.append\(save, state, exportButton\)/);
  assert.match(css, /\.nbComposerRow \.nbExport \{[\s\S]*?margin-left: auto/);
  assert.doesNotMatch(css, /#notebookPane \.nbComposerRow \{ flex-direction: row-reverse; \}/);
});

test("F：目录页移除导出本书笔记与重复分隔线，笔记页导出仍在", () => {
  const outline = app.slice(app.indexOf("function openOutline"), app.indexOf('$("outline").onclick'));
  assert.doesNotMatch(outline, /exportBookNotes|outlineExport|导出 HTML/);
  assert.match(css, /\.outlineExport \{/, "笔记弹窗仍保留导出行样式");
  assert.match(app, /action\("导出 HTML", \(\) => exportBookNotes\("html"\)/);
});

test("G：书架视图不展示彩签，叠放视图保留", () => {
  assert.doesNotMatch(app, /function spineTags/);
  assert.doesNotMatch(app, /if \(tags\) b\.append\(tags\)/);
  assert.match(app, /coverTags\(item\.tags \?\? \[\]\)/);
});

test("H：阅读时隐藏导入电子书与账号与同步，首页／书架不受影响", () => {
  assert.match(css, /body:has\(#reader:not\(\[hidden\]\)\) #import,\s*body:has\(#reader:not\(\[hidden\]\)\) #syncEntry \{\s*display: none;/);
  assert.match(html, /id="import" aria-label="导入电子书"/);
});
