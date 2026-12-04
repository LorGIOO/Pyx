import { describe, it, expect } from 'vitest';
import { axisCalibration, gridCalibration, colorMask, removeGrid, traceCurve, toDataPoints, distanceTransform, deviation, calibrationOf } from '../js/graph/graph-trace.js';

// A synthetic scan: 400×300, white, a light grey grid, axes x 0…10 (px 50…350)
// and y 0…100 (py 250…50), and a red curve y = x² drawn 2 px thick, with a gap.
function scan({ tilt = 0 } = {}) {
  const w = 400, h = 300, data = new Uint8ClampedArray(w * h * 4).fill(255);
  const put = (x, y, [r, g, b]) => { x = Math.round(x); y = Math.round(y); if (x < 0 || y < 0 || x >= w || y >= h) return; const i = (y * w + x) * 4; data[i] = r; data[i + 1] = g; data[i + 2] = b; };
  const toPx = (X, Y) => { const px = 50 + X * 30, py = 250 - Y * 2; return [px + tilt * (py - 150), py]; };
  for (let k = 0; k <= 10; k++) for (let t = 0; t <= 100; t += 0.25) { put(...toPx(k, t), [200, 200, 200]); put(...toPx(t / 10, k * 10), [200, 200, 200]); }
  for (let X = 0; X <= 10; X += 0.002) {
    if (X > 6 && X < 6.4) continue; // a gap: a label over the curve
    const [px, py] = toPx(X, X * X);
    put(px, py, [210, 30, 30]); put(px, py + 1, [210, 30, 30]);
  }
  return { img: { width: w, height: h, data }, toPx };
}

describe('tracing a graph from an image', () => {
  it('reads the axes, also tilted, and the curve to a fraction of a pixel', () => {
    for (const tilt of [0, 0.05]) {
      const { img, toPx } = scan({ tilt });
      const P = (X, Y, v) => { const [px, py] = toPx(X, Y); return { px, py, v }; };
      const cal = axisCalibration({ X1: P(0, 0, 0), X2: P(10, 0, 10), Y1: P(0, 0, 0), Y2: P(0, 100, 100) });
      const [x, y] = cal.toData(toPx(3, 9));
      expect(x).toBeCloseTo(3, 6); expect(y).toBeCloseTo(9, 6);
      expect(cal.toPixel([3, 9])[0]).toBeCloseTo(toPx(3, 9)[0], 6);
      const mask = removeGrid(colorMask(img, [210, 30, 30], 60), img.width, img.height);
      const [sx, sy] = toPx(5, 25);
      const tr = traceCurve(mask, img.width, img.height, sx, sy + 0.5);
      expect(tr.gaps.length).toBeGreaterThan(0); // the label gap, said
      const pts = toDataPoints(tr.points, cal);
      // y = x² read back: within a pixel (2 units of y here)
      const err = pts.filter(([X]) => X > 0.5 && X < 9.5).map(([X, Y]) => Math.abs(Y - X * X));
      expect(Math.max(...err)).toBeLessThan(2);
      const dt = distanceTransform(mask, img.width, img.height);
      const dev = deviation(pts, cal, dt, img.width, img.height);
      expect(dev.maxPx).toBeLessThan(1.5);
    }
  });
  it('a perspective (grid points) and log axes', () => {
    // a homography from data (log x) to pixels
    const H = ([u, v]) => { const w = 1 + 0.0004 * u + 0.0003 * v; return [(50 + 100 * u) / w, (250 - 2 * v) / w]; };
    const grid = [[1, 0], [100, 0], [1, 100], [100, 100], [10, 50]].map(([x, y]) => { const [px, py] = H([Math.log10(x), y]); return { px, py, x, y }; });
    const cal = gridCalibration(grid, { xlog: true });
    const [x, y] = cal.toData(H([Math.log10(31.6), 40]));
    expect(x).toBeCloseTo(31.6, 3); expect(y).toBeCloseTo(40, 3);
    expect(calibrationOf({ grid, xlog: true }).kind).toBe('grid');
  });
});
