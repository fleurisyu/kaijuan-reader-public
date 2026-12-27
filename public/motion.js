// Time and distances are independent of the display refresh rate.
export function turnPlan(single, fan) {
  const count = fan ? 4 : 1;
  const duration = (single ? 300 : 360) + (fan ? 70 : 0);
  const delay = fan ? 68 : 0;
  return { count, duration, delay, total: duration + (count - 1) * delay };
}

// Integrate the tangent along a circular arc of unit length. The spine stays
// fixed. Split at the silhouette so the nearer face can hide the far face.
export function leafProfile(t, single) {
  const u = t * (2 - t);
  const phase = single ? u * Math.PI / 2 : t * t * (3 - 2 * t) * Math.PI;
  const lift = Math.sin(phase);
  const bend = 0.68 * lift * (single ? 1 - u : 1);
  const angle = phase + bend;
  const split = bend > 1e-6 ? (angle - Math.PI / 2) / (2 * bend) : -1;
  const point = (s) => {
    // sinc keeps the arc well conditioned as the sheet settles flat.
    const b = bend * s;
    const radius = b < 1e-6 ? s : Math.sin(b) / bend;
    return {
      x: radius * Math.cos(angle - b),
      z: radius * Math.sin(angle - b),
    };
  };
  return { lift, split, point };
}

export const RISE_MS = 720;
export const BURST_MS = 1200;
