import { test } from "node:test";
import assert from "node:assert/strict";
import {
  TURN_BAND,
  TURN_MIN_BAND,
  verticalTurn,
  turnZoneGeometry,
} from "../public/ui-polish.js";

const desk = { left: 0, right: 1000, top: 0, bottom: 800, width: 1000, height: 800 };
const spread = { left: 60, right: 935, width: 875 };
const left = { left: 60, width: 437.5 };

const at = (x, extra = {}) =>
  turnZoneGeometry({ x, desk, spread, left, guarded: false, narrow: false, panel: false, ...extra });

test("上下允许范围放大到桌面 4%~99%，工具条与页脚之外都能翻页", () => {
  assert.equal(verticalTurn(desk.top + desk.height * 0.04, desk), true);
  assert.equal(verticalTurn(desk.bottom - desk.height * 0.01, desk), true);
  assert.equal(verticalTurn(desk.top + desk.height * 0.02, desk), false);
  assert.equal(verticalTurn(desk.bottom + 1, desk), false);
  // 旧规则从 10% 才开始，4%~10% 是新增的可点带。
  assert.equal(verticalTurn(desk.top + desk.height * 0.07, desk), true);
});

test("未选笔、未开面板时整张纸按中线分前后", () => {
  assert.deepEqual(at(100), { forward: false });
  assert.deepEqual(at(700), { forward: true });
  assert.deepEqual(at(20), { forward: false });
  assert.deepEqual(at(980), { forward: true });
});

test("选了笔或开了面板：左右留白与书脊两侧成明显加宽的翻页带", () => {
  const guarded = { guarded: true };
  const band = Math.max(TURN_MIN_BAND, left.width * TURN_BAND);
  // 左外侧只后退
  assert.deepEqual(at(20, guarded), { forward: false });
  assert.deepEqual(at(spread.left + band - 1, guarded), { forward: false });
  // 右外侧与桌面右留白只前进
  assert.deepEqual(at(spread.right - band + 1, guarded), { forward: true });
  assert.deepEqual(at(980, guarded), { forward: true });
  // 书脊带：面板展开时也能向前翻，旧实现这里完全点不到
  const gutter = spread.left + left.width;
  assert.deepEqual(at(gutter - band + 1, guarded), { forward: true });
  assert.deepEqual(at(gutter + band - 1, { ...guarded, panel: true }), { forward: true });
});

test("选了笔或开了面板时正文区不参与翻页，划选与勾画不受影响", () => {
  const band = Math.max(TURN_MIN_BAND, left.width * TURN_BAND);
  const textLeft = spread.left + band + 10;
  const textRight = spread.left + left.width - band - 10;
  assert.equal(at(textLeft, { guarded: true }), null);
  assert.equal(at(textRight, { guarded: true }), null);
  assert.equal(at(spread.left + left.width + band + 40, { guarded: true }), null);
  // 未选中笔时同一位置仍可翻页，键盘翻页与点击逻辑不变
  assert.deepEqual(at(textLeft), { forward: false });
});

test("窄屏单页：靠近左右页边才是翻页带，中间仍是正文", () => {
  const half = { left: 100, width: 800 };
  const single = { left: 100, right: 900, width: 800 };
  const narrow = (x) =>
    turnZoneGeometry({
      x, desk, spread: single, left: half,
      guarded: true, narrow: true, panel: false,
    });
  assert.deepEqual(narrow(120), { forward: false });
  assert.deepEqual(narrow(880), { forward: true });
  assert.equal(narrow(500), null);
});

test("面板展开时未选笔也按左页中线判断前后", () => {
  // guarded 为 false（无工具）但面板展开：沿用原有左页中线规则
  assert.deepEqual(at(left.left + left.width / 2 - 1, { panel: true }), { forward: false });
  assert.deepEqual(at(left.left + left.width / 2 + 1, { panel: true }), { forward: true });
});
