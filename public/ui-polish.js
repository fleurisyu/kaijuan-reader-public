// 翻页带与页面来源判断的纯逻辑，便于脱离 DOM 单测。
// 纸面左右留白（含页边距与书脊两侧）是鼠标翻页区；正文留给划选、勾画与批注。

export const TURN_BAND = 0.18; // 每页外侧按页宽计
export const TURN_MIN_BAND = 30; // 至少 30px 可点
export const TURN_TOP = 0.04;
export const TURN_BOTTOM = 0.01;

export function verticalTurn(y, desk, top = TURN_TOP, bottom = TURN_BOTTOM) {
  return (
    y >= desk.top + desk.height * top &&
    y <= desk.bottom - desk.height * bottom
  );
}

// desk/spread/left 为 getBoundingClientRect 同形状的矩形。
// guarded：已选笔或已展开面板，此时正文不参与翻页，只留页边与书脊带。
// 返回 null 或 { forward }。
export function turnZoneGeometry({ x, desk, spread, left, guarded, narrow, panel }) {
  const half = left?.width || spread.width / 2;
  const band = Math.max(TURN_MIN_BAND, half * TURN_BAND);
  const center = desk.left + desk.width / 2;
  if (!guarded)
    return {
      forward:
        panel || narrow
          ? x >= (left?.left ?? spread.left) + half / 2
          : x >= center,
    };
  const leftOuter = spread.left + band;
  const gutterLeft = spread.left + half - band;
  const gutterRight = spread.left + half + band;
  const rightOuter = spread.right - band;
  if (x <= leftOuter) return { forward: false };
  if (x >= rightOuter || (x >= gutterLeft && x <= gutterRight))
    return { forward: true };
  return null;
}

// 全部笔记本页的「返回阅读」只在从阅读界面／抽屉进入时出现。
export function themesBackVisible({ fromReader, page }) {
  return fromReader === true && page === "themes";
}

// 同段已有的某一层勾画；切回 AI 记录只查看已有层，不新建。
export function overlappingLayer(m, marks = [], tool) {
  return (
    marks.find(
      (other) => other.tool === tool && other.start < m.end && other.end > m.start,
    ) ?? null
  );
}
