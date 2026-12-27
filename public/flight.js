import { leafProfile, turnPlan } from "./motion.js";

export const BookFlight = (() => {
  const reduced = matchMedia("(prefers-reduced-motion: reduce)");
  const paper = new Image();
  paper.src = "art/paper.png";
  let running;
  // 记录最近一次翻动的张数，便于验收「普通翻页只翻一张」。
  let last = { count: 0, fan: false, single: false, forward: true };

  function stop() {
    if (!running) return;
    cancelAnimationFrame(running.frame);
    running.canvas.remove();
    running = null;
  }
  reduced.addEventListener("change", stop);
  addEventListener("resize", stop);
  addEventListener("pagehide", stop);

  // Sample the blank stock once per paper colour, never the rendered text.
  let stock;
  function paperPattern(ctx, tone, tint) {
    if (!paper.naturalWidth) return tone;
    if (stock?.tone !== tone || stock.tint !== tint) {
      const sheet = document.createElement("canvas");
      const w = paper.naturalWidth, h = paper.naturalHeight;
      sheet.width = Math.round(w * 0.33);
      sheet.height = Math.round(h * 0.71);
      const g = sheet.getContext("2d");
      g.drawImage(paper, -w * 0.11, -h * 0.17);
      g.globalCompositeOperation = "multiply";
      g.globalAlpha = tint;
      g.fillStyle = tone;
      g.fillRect(0, 0, sheet.width, sheet.height);
      stock = { tone, tint, sheet };
    }
    return ctx.createPattern(stock.sheet, "repeat") || tone;
  }

  function drawLeaf(ctx, width, height, progress, single, leaf) {
    const { lift, split, point } = leafProfile(progress, single);
    function face(from, to) {
      const start = point(from), end = point(to);
      if (Math.abs(end.x - start.x) * width < 0.5) return;
      const path = new Path2D();
      // Project both long edges from the same arc. The bottom corner leads.
      for (let i = 0; i <= 20; i++) {
        const { x, z } = point(from + (to - from) * i / 20);
        path.lineTo(width * (x + 0.025 * z), height * -0.055 * z);
      }
      for (let i = 20; i >= 0; i--) {
        const { x, z } = point(from + (to - from) * i / 20);
        path.lineTo(width * (x - 0.05 * z), height * (1 + 0.044 * z));
      }
      path.closePath();
      ctx.save();
      ctx.fillStyle = leaf.fill;
      ctx.shadowColor = "rgba(29,19,10," + 0.38 * lift + ")";
      ctx.shadowBlur = 16 * lift;
      ctx.shadowOffsetX = width * 0.024 * lift;
      ctx.shadowOffsetY = 5 * lift;
      ctx.fill(path);
      ctx.restore();
      const light = ctx.createLinearGradient(start.x * width, 0, end.x * width, 0);
      light.addColorStop(0, "rgba(50,31,12,.24)");
      light.addColorStop(0.16, "rgba(78,51,24,.065)");
      light.addColorStop(0.62, leaf.dark ? "rgba(250,240,208,.12)" : "rgba(255,253,235,.32)");
      light.addColorStop(0.96, "rgba(96,64,33,.07)");
      light.addColorStop(1, "rgba(51,34,14,.19)");
      ctx.save();
      ctx.globalAlpha *= 0.25 + 0.75 * lift;
      ctx.fillStyle = light;
      ctx.fill(path);
      ctx.strokeStyle = leaf.dark ? "#b7aa8055" : "#9a7d535c";
      ctx.stroke(path);
      ctx.restore();
    }
    if (split > 0 && split < 1) {
      face(0, split);
      face(split, 1);
    } else face(0, 1);
  }

  function play(host, { forward, fan, single, paper: tone, tint = 0.9, dark }) {
    stop();
    last = { count: 0, fan: false, single: !!single, forward: !!forward };
    if (reduced.matches || !host.isConnected) return;
    const { width: w, height: h } = host.getBoundingClientRect();
    if (!w || !h) return;
    const canvas = document.createElement("canvas");
    canvas.className = "page-flight";
    canvas.setAttribute("aria-hidden", "true");
    const scale = Math.min(devicePixelRatio, 1.6);
    canvas.width = Math.round(w * scale);
    canvas.height = Math.round(h * scale);
    host.append(canvas);
    const ctx = canvas.getContext("2d");
    ctx.scale(scale, scale);
    const leaf = { fill: paperPattern(ctx, tone || "#fbf7ef", tint), dark };
    const width = w * (single ? 0.925 : 0.4375);
    const spine = single ? (forward ? 0.07 : 0.995) : 0.4975;
    const { count, duration, delay, total } = turnPlan(single, fan);
    last = { count, fan: !!fan, single: !!single, forward: !!forward };
    const job = { canvas, frame: 0 };
    running = job;
    const start = performance.now();
    function tick(now) {
      const elapsed = Math.max(0, now - start);
      if (elapsed >= total) {
        stop();
        return;
      }
      ctx.clearRect(0, 0, w, h);
      ctx.save();
      ctx.translate(w * spine, h * 0.11);
      ctx.scale(forward ? 1 : -1, 1);
      // Draw the leaves nearest the desk first, then the upright ones.
      const visible = [];
      for (let i = 0; i < count; i++) {
        const t = (elapsed - i * delay) / duration;
        if (t >= 0 && t < 1) visible.push(t);
      }
      const peak = single ? 1 : 0.5;
      visible.sort((a, b) => Math.abs(b - peak) - Math.abs(a - peak));
      for (const t of visible) {
        ctx.globalAlpha = Math.min(1, (1 - t) * 5);
        drawLeaf(ctx, width, h * 0.84, t, single, leaf);
      }
      ctx.restore();
      job.frame = requestAnimationFrame(tick);
    }
    tick(start);
  }
  return { play, stop, shape: () => last };
})();

// Retain the read-only animation diagnostic used by browser acceptance runs.
window.BookFlight = { shape: BookFlight.shape };
