import { RISE_MS, BURST_MS } from "./motion.js";

const reduced = matchMedia("(prefers-reduced-motion: reduce)");
let frame;

export function stopStars() {
  if (!frame) return;
  cancelAnimationFrame(frame);
  frame = null;
  const canvas = document.getElementById("stars");
  canvas.width = canvas.height = 0;
  canvas.parentElement.classList.remove("arriving");
}
reduced.addEventListener("change", stopStars);
addEventListener("resize", stopStars);
addEventListener("pagehide", stopStars);

export function playStars() {
  stopStars();
  if (reduced.matches) return;
  const canvas = document.getElementById("stars");
  const host = canvas.parentElement;
  const { width: w, height: h, top } = host.getBoundingClientRect();
  if (!w || !h) return;
  const hit = document.querySelector("header").getBoundingClientRect().bottom - top;
  const scale = Math.min(devicePixelRatio, 1.5);
  canvas.width = w * scale;
  canvas.height = h * scale;
  const ctx = canvas.getContext("2d");
  ctx.scale(scale, scale);
  host.style.setProperty("--rise", RISE_MS + "ms");
  host.style.setProperty("--reveal", BURST_MS * 0.8 + "ms");
  host.classList.add("arriving");
  const center = w / 2;
  const drift = Math.min(16, w * 0.024);
  const trailX = t => center + drift * Math.sin(2 * Math.PI * t) * Math.sin(Math.PI * t);
  const trailY = t => hit + (h - hit) * (1 - t) ** 1.35;
  const sparks = Array.from({ length: w < 600 ? 70 : 130 }, (_, i) => ({
    angle: Math.random() * Math.PI * 2,
    distance: 0.2 + 0.8 * Math.random(),
    lag: Math.random(),
    life: 0.64 + Math.random() * 0.36,
    radius: i % 9 ? 0.6 + Math.random() : 2.6 + Math.random() * 2,
  }));
  // The same soft gold light follows the tip, then grazes the navigation edge.
  const light = ctx.createRadialGradient(0, 0, 0, 0, 0, 1);
  light.addColorStop(0, "#fff7d9");
  light.addColorStop(0.24, "#ffda8d85");
  light.addColorStop(1, "#ffc67200");
  function glow(x, y, rx, ry, opacity) {
    ctx.save();
    ctx.translate(x, y);
    ctx.scale(rx, ry);
    ctx.globalAlpha = opacity;
    ctx.fillStyle = light;
    ctx.fillRect(-1, -1, 2, 2);
    ctx.restore();
  }
  function glint(x, y, r) {
    ctx.beginPath();
    if (r < 2) ctx.arc(x, y, r, 0, Math.PI * 2);
    else for (let i = 0; i < 8; i++) {
      const a = Math.PI * i / 4, size = i % 2 ? 0.24 * r : r;
      ctx.lineTo(x + Math.cos(a) * size, y + Math.sin(a) * size * 1.3);
    }
    ctx.fill();
  }
  const start = performance.now();
  function draw(now) {
    const elapsed = Math.max(0, now - start);
    const p = (elapsed - RISE_MS) / BURST_MS;
    if (p >= 1 || host.hidden) return stopStars();
    ctx.clearRect(0, 0, w, h);
    ctx.fillStyle = "#ffe5a4";
    if (p < 0) {
      const rise = elapsed / RISE_MS;
      const x = trailX(rise), y = trailY(rise);
      const tail = Math.min(0.22, rise, (1 - rise) * 1.6);
      glow(x, y, 20, 34, 0.72);
      for (const { angle, lag, radius } of sparks) {
        const t = rise - lag * tail;
        const swirl = Math.sin(angle + rise * 5) * (3 + lag * 17);
        ctx.globalAlpha = (1 - lag) * 0.78;
        glint(trailX(t) + swirl, trailY(t), radius * (1 - lag * 0.45));
      }
      ctx.globalAlpha = 1;
      ctx.fillStyle = "#fff9dd";
      glint(x, y, 7 + rise * 2);
    } else {
      const flash = Math.max(0, 1 - p * 2.6);
      if (flash) {
        glow(center, hit, 35 + 55 * p, 40, flash * 0.78);
        glow(center, hit, w * (0.08 + (1 - flash) * 0.38), 2.5, flash);
      }
      for (const { angle, distance, radius, lag, life } of sparks) {
        const t = (p - lag * 0.06) / life;
        if (t < 0 || t >= 1) continue;
        const spread = 1 - (1 - t) ** 2.4;
        const shimmer = 0.77 + 0.23 * Math.cos(angle + t * 14);
        ctx.globalAlpha = (1 - t * t) * shimmer;
        glint(center + Math.cos(angle) * distance * spread * w * 0.58,
          hit + h * (spread * distance * (0.16 + Math.sin(angle) * 0.46) + t * t * 0.38),
          radius * shimmer);
      }
      ctx.globalAlpha = flash;
      glint(center, hit, 9 + 12 * Math.sin(Math.PI * flash));
    }
    frame = requestAnimationFrame(draw);
  }
  frame = requestAnimationFrame(draw);
}
