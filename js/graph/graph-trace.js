// Tracing an old graph from an image (a scan, a photo, a capture of a PDF)
// back into DATA: axes with their real scale and each curve as numbers.
// What the eye does by hand, done by the classic computer-vision way — the
// geometry is computed, never invented:
//
//   · calibration: two points per axis (any angle, axes need not be at right
//     angles), linear or logarithmic; with four or more points whose x AND y
//     are known (grid crossings) a perspective correction (homography) for a
//     photo or a tilted scan; the residual of the extra points says how good
//     it is, in pixels;
//   · the curve's ink: the pixels close to its colour (picked with the
//     eyedropper), with the grid lines — long straight runs — taken out;
//   · its centre line, column by column from the point clicked, following the
//     curve across crossings and gaps (dashed lines) by continuity of its
//     slope, at sub-pixel precision (the centroid of the stroke);
//   · the check: how far the redrawn curve is from the original ink, by a
//     distance transform of the ink, in pixels and in the axes' units.
//
// Nothing here fills a part of a curve that is not in the image: a stretch
// with no ink is left as a gap and said so.

/* ---------------- calibration ---------------- */

const cross = (a, b) => a[0] * b[1] - a[1] * b[0];

/**
 * From two points on each axis: X1, X2 ({ px, py, v }) on the x axis and
 * Y1, Y2 on the y axis. The axes may be tilted and not at right angles: a
 * point's x is read along the direction of the y axis, and the other way.
 * Returns { toData([px, py]) → [x, y], toPixel([x, y]) → [px, py] }.
 */
export function axisCalibration({ X1, X2, Y1, Y2, xlog = false, ylog = false }) {
  const fx = (v) => (xlog ? Math.log10(v) : v), fy = (v) => (ylog ? Math.log10(v) : v);
  const ix = (u) => (xlog ? 10 ** u : u), iy = (u) => (ylog ? 10 ** u : u);
  const u = [X2.px - X1.px, X2.py - X1.py];           // along x
  const w = [Y2.px - Y1.px, Y2.py - Y1.py];           // along y
  const cu = cross(u, w);
  if (Math.abs(cu) < 1e-9) throw new Error('Los dos ejes no pueden ser paralelos: elige los puntos en ejes distintos.');
  const ax = fx(X1.v), bx = fx(X2.v), ay = fy(Y1.v), by = fy(Y2.v);
  if (!Number.isFinite(ax) || !Number.isFinite(bx) || !Number.isFinite(ay) || !Number.isFinite(by)) throw new Error('Un valor de un eje logarítmico tiene que ser mayor que 0.');
  if (ax === bx || ay === by) throw new Error('Los dos puntos de un eje tienen que tener valores distintos.');
  const toData = ([px, py]) => {
    // x: how far along u, measured parallel to w (and vice versa)
    const sx = cross([px - X1.px, py - X1.py], w) / cross(u, w);
    const sy = cross([px - Y1.px, py - Y1.py], u) / cross(w, u);
    return [ix(ax + sx * (bx - ax)), iy(ay + sy * (by - ay))];
  };
  // the inverse: P = X1 + sx·u + k·w with x(P) = target, then fix y
  const toPixel = ([x, y]) => {
    const sx = (fx(x) - ax) / (bx - ax), sy = (fy(y) - ay) / (by - ay);
    // P such that cross(P−X1, w)/cross(u,w) = sx and cross(P−Y1, u)/cross(w,u) = sy
    // → linear 2×2 in (px, py)
    const a1 = w[1], b1 = -w[0], c1 = sx * cross(u, w) + (X1.px * w[1] - X1.py * w[0]);
    const a2 = u[1], b2 = -u[0], c2 = sy * cross(w, u) + (Y1.px * u[1] - Y1.py * u[0]);
    const det = a1 * b2 - a2 * b1;
    return [(c1 * b2 - c2 * b1) / det, (a1 * c2 - a2 * c1) / det];
  };
  return { kind: 'axes', toData, toPixel, xlog, ylog };
}

/** Solve n×n (small) by Gaussian elimination with pivoting. */
function solve(A, b) {
  const n = b.length;
  const M = A.map((r, i) => [...r, b[i]]);
  for (let c = 0; c < n; c++) {
    let p = c;
    for (let r = c + 1; r < n; r++) if (Math.abs(M[r][c]) > Math.abs(M[p][c])) p = r;
    [M[c], M[p]] = [M[p], M[c]];
    if (Math.abs(M[c][c]) < 1e-14) return null;
    for (let r = 0; r < n; r++) { if (r === c) continue; const f = M[r][c] / M[c][c]; for (let k = c; k <= n; k++) M[r][k] -= f * M[c][k]; }
  }
  return M.map((r, i) => r[n] / r[i]);
}

/** The homography taking points `src` to `dst` (least squares, ≥ 4 pairs). */
function homography(src, dst) {
  // normalise both sets (Hartley) for a well-conditioned system
  const norm = (pts) => {
    const cx = pts.reduce((s, p) => s + p[0], 0) / pts.length, cy = pts.reduce((s, p) => s + p[1], 0) / pts.length;
    const d = pts.reduce((s, p) => s + Math.hypot(p[0] - cx, p[1] - cy), 0) / pts.length || 1;
    const k = Math.SQRT2 / d;
    return { T: [[k, 0, -k * cx], [0, k, -k * cy], [0, 0, 1]], P: pts.map((p) => [k * (p[0] - cx), k * (p[1] - cy)]) };
  };
  const a = norm(src), b = norm(dst);
  // h33 = 1: 8 unknowns, normal equations
  const rows = [], rhs = [];
  a.P.forEach(([x, y], i) => {
    const [u, v] = b.P[i];
    rows.push([x, y, 1, 0, 0, 0, -u * x, -u * y]); rhs.push(u);
    rows.push([0, 0, 0, x, y, 1, -v * x, -v * y]); rhs.push(v);
  });
  const AtA = Array.from({ length: 8 }, (_, i) => Array.from({ length: 8 }, (_, j) => rows.reduce((s, r) => s + r[i] * r[j], 0)));
  const Atb = Array.from({ length: 8 }, (_, i) => rows.reduce((s, r, k) => s + r[i] * rhs[k], 0));
  const h = solve(AtA, Atb);
  if (!h) return null;
  const Hn = [[h[0], h[1], h[2]], [h[3], h[4], h[5]], [h[6], h[7], 1]];
  // H = Tb⁻¹ · Hn · Ta
  const inv3 = (m) => {
    const [[a1, b1, c1], [d1, e1, f1], [g1, h1, i1]] = m;
    const A = e1 * i1 - f1 * h1, B = -(d1 * i1 - f1 * g1), C = d1 * h1 - e1 * g1;
    const det = a1 * A + b1 * B + c1 * C;
    return [[A / det, -(b1 * i1 - c1 * h1) / det, (b1 * f1 - c1 * e1) / det], [B / det, (a1 * i1 - c1 * g1) / det, -(a1 * f1 - c1 * d1) / det], [C / det, -(a1 * h1 - b1 * g1) / det, (a1 * e1 - b1 * d1) / det]];
  };
  const mul = (X, Y) => X.map((r) => Y[0].map((_, j) => r.reduce((s, v, k) => s + v * Y[k][j], 0)));
  return mul(mul(inv3(b.T), Hn), a.T);
}
const apply = (H, [x, y]) => { const w = H[2][0] * x + H[2][1] * y + H[2][2]; return [(H[0][0] * x + H[0][1] * y + H[0][2]) / w, (H[1][0] * x + H[1][1] * y + H[1][2]) / w]; };

/**
 * From four or more points whose x AND y are known — grid crossings —: the
 * perspective of a photo or a scan that is not flat, corrected. In the
 * axes' scale (log where they are log).
 */
export function gridCalibration(points, { xlog = false, ylog = false } = {}) {
  if (points.length < 4) throw new Error('Hacen falta al menos 4 puntos con x e y conocidas.');
  const fx = (v) => (xlog ? Math.log10(v) : v), fy = (v) => (ylog ? Math.log10(v) : v);
  const src = points.map((p) => [p.px, p.py]);
  const dst = points.map((p) => [fx(p.x), fy(p.y)]);
  const H = homography(src, dst), Hi = homography(dst, src);
  if (!H || !Hi) throw new Error('Los puntos no sirven para corregir la perspectiva (¿están alineados?).');
  const toData = (p) => { const [u, v] = apply(H, p); return [xlog ? 10 ** u : u, ylog ? 10 ** v : v]; };
  const toPixel = ([x, y]) => apply(Hi, [fx(x), fy(y)]);
  return { kind: 'grid', toData, toPixel, xlog, ylog };
}

/** The calibration of a stored description (model.trace.calib). */
export function calibrationOf(c) {
  if (!c) return null;
  if (c.grid && c.grid.length >= 4) return gridCalibration(c.grid, c);
  if (c.X1 && c.X2 && c.Y1 && c.Y2) return axisCalibration(c);
  return null;
}

/** How far, in pixels, the calibration puts its own points from where they
 *  were clicked (root mean square): its quality. */
export function calibrationResidual(cal, c) {
  const pts = [];
  if (c.grid) for (const p of c.grid) pts.push({ px: p.px, py: p.py, x: p.x, y: p.y });
  const res = [];
  for (const p of pts) {
    const [qx, qy] = cal.toPixel([p.x, p.y]);
    res.push(Math.hypot(qx - p.px, qy - p.py));
  }
  // axis points: only their own coordinate is known
  for (const [k, axis] of [['X1', 0], ['X2', 0], ['Y1', 1], ['Y2', 1]]) {
    const p = c[k];
    if (!p) continue;
    const d = cal.toData([p.px, p.py])[axis];
    const scale = axis === 0 ? cal.toData([p.px + 1, p.py])[0] - d : cal.toData([p.px, p.py + 1])[1] - d;
    if (scale) res.push(Math.abs((d - p.v) / scale));
  }
  return res.length ? Math.sqrt(res.reduce((s, r) => s + r * r, 0) / res.length) : 0;
}

/** Size of one pixel, in the axes' units, at the data point (x, y). */
export function pixelSize(cal, [x, y]) {
  const [px, py] = cal.toPixel([x, y]);
  const a = cal.toData([px + 0.5, py]), b = cal.toData([px - 0.5, py]);
  const c = cal.toData([px, py + 0.5]), d = cal.toData([px, py - 0.5]);
  return { dx: Math.hypot(a[0] - b[0], c[0] - d[0]), dy: Math.hypot(a[1] - b[1], c[1] - d[1]) };
}

/* ---------------- the ink of a curve ---------------- */

/** [r, g, b] of the pixel at (x, y). */
export function pixelAt(img, x, y) {
  const i = (Math.round(y) * img.width + Math.round(x)) * 4;
  return [img.data[i], img.data[i + 1], img.data[i + 2]];
}

/**
 * How much each pixel looks like the colour `rgb` (0…1, as a weight for the
 * centroid), 0 beyond `tol` (a distance in RGB, 0…441). A grey/black curve on
 * a white page works the same: pick it with the eyedropper.
 */
export function colorMask(img, rgb, tol = 60) {
  const { width: w, height: h, data } = img;
  const m = new Float32Array(w * h);
  const [R, G, B] = rgb;
  for (let i = 0, p = 0; p < w * h; p++, i += 4) {
    const d = Math.hypot(data[i] - R, data[i + 1] - G, data[i + 2] - B);
    if (d <= tol) m[p] = 1 - (d / tol) * 0.6;
  }
  return m;
}

/**
 * The grid out of a mask: long straight horizontal and vertical runs (more
 * than `frac` of the width / height) are removed, except where a curve
 * crosses them (ink right above and below a horizontal line's pixel).
 */
export function removeGrid(mask, w, h, frac = 0.35) {
  const m = mask.slice();
  const minH = Math.max(20, Math.floor(w * frac)), minV = Math.max(20, Math.floor(h * frac));
  for (let y = 0; y < h; y++) {
    let x = 0;
    while (x < w) {
      if (!mask[y * w + x]) { x++; continue; }
      let e = x; while (e < w && mask[y * w + e]) e++;
      if (e - x >= minH) for (let k = x; k < e; k++) {
        const up = y > 1 && mask[(y - 2) * w + k], dn = y < h - 2 && mask[(y + 2) * w + k];
        if (!(up && dn)) m[y * w + k] = 0;
      }
      x = e;
    }
  }
  for (let x = 0; x < w; x++) {
    let y = 0;
    while (y < h) {
      if (!mask[y * w + x]) { y++; continue; }
      let e = y; while (e < h && mask[e * w + x]) e++;
      if (e - y >= minV) for (let k = y; k < e; k++) {
        const l = x > 1 && mask[k * w + x - 2], r = x < w - 2 && mask[k * w + x + 2];
        if (!(l && r)) m[k * w + x] = 0;
      }
      y = e;
    }
  }
  return m;
}

/** Vertical runs of ink in column x: [{ a, b, c (centroid), mass }]. */
function runsIn(mask, w, h, x) {
  const out = [];
  let y = 0;
  while (y < h) {
    if (!mask[y * w + x]) { y++; continue; }
    let e = y, s = 0, sy = 0;
    while (e < h && mask[e * w + x]) { const m = mask[e * w + x]; s += m; sy += m * (e + 0.5); e++; }
    out.push({ a: y, b: e, c: sy / s, mass: s });
    y = e;
  }
  return out;
}

/**
 * The centre line of the curve through the clicked point (sx, sy), as
 * pixel points [x + 0.5, y] — one per column, sub-pixel. It follows the curve
 * both ways by continuity (the run nearest to where its slope says it goes),
 * bridges gaps up to `maxGap` columns (dashed lines, a label on top) and
 * stops where the ink ends. Returns { points, gaps: [[x0, x1]…] }.
 */
export function traceCurve(mask, w, h, sx, sy, { maxGap = 25, maxJump = 0 } = {}) {
  const jump = maxJump || Math.max(6, Math.round(h * 0.04));
  const start = Math.round(sx);
  const runs0 = runsIn(mask, w, h, start);
  if (!runs0.length) throw new Error('No hay trazo del color elegido en ese punto: pincha justo sobre la curva.');
  const r0 = runs0.reduce((a, r) => (Math.abs(r.c - sy) < Math.abs(a.c - sy) ? r : a));
  const pts = new Map([[start, r0.c]]);
  const gaps = [];
  for (const dir of [1, -1]) {
    let x = start + dir, lastX = start, lastY = r0.c, slope = 0, miss = 0;
    while (x >= 0 && x < w) {
      const pred = lastY + slope * (x - lastX);
      const runs = runsIn(mask, w, h, x).filter((r) => Math.abs(r.c - pred) <= jump + miss * 0.5 * Math.abs(slope || 1) && r.b - r.a < h * 0.3);
      if (runs.length) {
        // the nearest to the prediction; a thick blob (a crossing) is split by
        // taking the part of it nearest the prediction
        let best = runs.reduce((a, r) => (Math.abs(r.c - pred) < Math.abs(a.c - pred) ? r : a));
        let c = best.c;
        const thick = best.b - best.a;
        if (thick > 3 * Math.max(2, typicalWidth(pts, mask, w, h))) c = Math.min(best.b - 1, Math.max(best.a, pred));
        if (miss > 0) gaps.push(dir > 0 ? [lastX, x] : [x, lastX]);
        const s1 = (c - lastY) / (x - lastX);
        slope = pts.size > 3 ? 0.6 * slope + 0.4 * s1 : s1;
        pts.set(x, c); lastX = x; lastY = c; miss = 0;
      } else if (++miss > maxGap) break;
      x += dir;
    }
  }
  const points = [...pts.entries()].sort((a, b) => a[0] - b[0]).map(([x, y]) => [x + 0.5, y]);
  return { points, gaps: gaps.filter(([a, b]) => b - a > 2) };
}
function typicalWidth() { return 3; }

/** Pixel points → data points, thinned to one every `step` pixels and
 *  lightly smoothed (a 3-point average, which keeps sub-pixel detail). */
export function toDataPoints(pixels, cal, { step = 2, smooth = true } = {}) {
  const P = pixels.filter((_, i) => i % step === 0 || i === pixels.length - 1);
  // never across a gap: the two sides of a label are not neighbours
  const near = (a, b) => Math.abs(a[0] - b[0]) <= step * 1.5;
  const S = smooth && P.length > 4 ? P.map((p, i) => (i === 0 || i === P.length - 1 || !near(P[i - 1], p) || !near(p, P[i + 1]) ? p : [p[0], (P[i - 1][1] + 2 * p[1] + P[i + 1][1]) / 4])) : P;
  return S.map((p) => cal.toData(p)).filter(([x, y]) => Number.isFinite(x) && Number.isFinite(y));
}

/* ---------------- the check ---------------- */

/** Distance (pixels) from every pixel to the nearest ink (chamfer 3-4). */
export function distanceTransform(mask, w, h) {
  const INF = 1e9;
  const d = new Float32Array(w * h);
  for (let i = 0; i < w * h; i++) d[i] = mask[i] ? 0 : INF;
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const i = y * w + x;
    if (x > 0) d[i] = Math.min(d[i], d[i - 1] + 3);
    if (y > 0) { d[i] = Math.min(d[i], d[i - w] + 3); if (x > 0) d[i] = Math.min(d[i], d[i - w - 1] + 4); if (x < w - 1) d[i] = Math.min(d[i], d[i - w + 1] + 4); }
  }
  for (let y = h - 1; y >= 0; y--) for (let x = w - 1; x >= 0; x--) {
    const i = y * w + x;
    if (x < w - 1) d[i] = Math.min(d[i], d[i + 1] + 3);
    if (y < h - 1) { d[i] = Math.min(d[i], d[i + w] + 3); if (x < w - 1) d[i] = Math.min(d[i], d[i + w + 1] + 4); if (x > 0) d[i] = Math.min(d[i], d[i + w - 1] + 4); }
  }
  for (let i = 0; i < w * h; i++) d[i] /= 3;
  return d;
}

/**
 * How far a redrawn curve (data points) is from the original ink: max and
 * mean, in pixels and in the y axis' units. Points over a gap of the ink
 * (more than `far` pixels away) are left out and counted.
 */
export function deviation(points, cal, dt, w, h, { far = 12 } = {}) {
  const ds = [], dys = [];
  let outside = 0;
  for (const p of points) {
    const [px, py] = cal.toPixel(p);
    const x = Math.round(px), y = Math.round(py);
    if (x < 0 || y < 0 || x >= w || y >= h) { outside++; continue; }
    const d = dt[y * w + x];
    if (d > far) { outside++; continue; }
    ds.push(d);
    dys.push(d * pixelSize(cal, p).dy);
  }
  const mean = (a) => (a.length ? a.reduce((s, v) => s + v, 0) / a.length : 0);
  return { maxPx: ds.length ? Math.max(...ds) : 0, meanPx: mean(ds), maxY: dys.length ? Math.max(...dys) : 0, meanY: mean(dys), checked: ds.length, outside };
}

/**
 * The uncertainty of a traced point, in the axes' units: half a pixel of
 * the reading itself, the calibration's residual and a quarter of the stroke
 * width (where in the stroke the line «is»), combined.
 */
export function traceUncertainty(cal, p, { residualPx = 0.5, strokePx = 2 } = {}) {
  const s = pixelSize(cal, p);
  const px = Math.sqrt(0.5 ** 2 + residualPx ** 2 + (strokePx / 4) ** 2);
  return { x: px * s.dx, y: px * s.dy };
}

/** The colours there are, beyond white, greys and black: to pick a curve
 *  with one click. [[r, g, b], …], most frequent first. */
export function curveColors(img, max = 8) {
  const counts = new Map();
  const { data } = img;
  for (let i = 0; i < data.length; i += 16) {
    const r = data[i], g = data[i + 1], b = data[i + 2];
    const mx = Math.max(r, g, b), mn = Math.min(r, g, b);
    if (mx - mn < 40) continue; // grey
    const k = ((r >> 4) << 8) | ((g >> 4) << 4) | (b >> 4);
    counts.set(k, (counts.get(k) || 0) + 1);
  }
  return [...counts.entries()].sort((a, b) => b[1] - a[1]).slice(0, max)
    .map(([k]) => [((k >> 8) & 15) * 16 + 8, ((k >> 4) & 15) * 16 + 8, (k & 15) * 16 + 8]);
}
