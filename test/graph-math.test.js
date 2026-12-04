import { describe, it, expect } from 'vitest';
import { parse, compile, toPgf, roots, extrema, intersections, integrate, fit, familyValue, seriesFunction, seriesInverse, sampleFunction, withUncertainty, inflections } from '../js/graph/graph-math.js';

const fn = (src, vars = {}) => { const t = parse(src, (n) => n === 'x' || n in vars); const f = compile(t); return (x) => f({ ...vars, x }); };

describe('expressions as GeoGebra takes them', () => {
  it('implicit products, powers, functions and sliders', () => {
    expect(fn('2x^2 - 3')(2)).toBe(5);
    expect(fn('mx + n', { m: 2, n: 1 })(3)).toBe(7);
    expect(fn('m(x+1)', { m: 3 })(1)).toBe(6);
    expect(fn('-x^2')(3)).toBe(-9);
    expect(fn('2^3^2')(0)).toBe(512);
    expect(fn('sin(pi/2) + ln(e) + log(100) + sqrt(16)')(0)).toBe(1 + 1 + 2 + 4);
    expect(fn('if(x<0, -x, x)')(-4)).toBe(4);
    expect(fn('x²+1')(3)).toBe(10);
    expect(() => parse('2x +', (n) => n === 'x')).toThrow();
  });
  it('the same expression for pgfplots, trig in radians', () => {
    expect(toPgf(parse('2x^2 - 3', (n) => n === 'x'))).toBe('((2*(x)^(2))-3)'.replace(/^\((.*)\)$/, '$1'));
    expect(toPgf(parse('m*x + n', (n) => ['x', 'm', 'n'].includes(n)), { m: 2, n: -1 })).toContain('(2)');
    expect(toPgf(parse('sin(x)', (n) => n === 'x'))).toBe('sin(deg(x))');
  });
});

describe('roots, extrema, intersections, integral', () => {
  it('finds them precisely', () => {
    const r = roots(fn('x^2 - 2'), -3, 3);
    expect(r.length).toBe(2);
    expect(r[1]).toBeCloseTo(Math.SQRT2, 10);
    const e = extrema(fn('x^3 - 3x'), -3, 3);
    expect(e.map((p) => p.kind)).toEqual(['max', 'min']);
    expect(e[0].x).toBeCloseTo(-1, 6);
    const i = intersections(fn('x'), fn('x^2'), -1, 2);
    expect(i.map((p) => Math.abs(+p.x.toFixed(8)))).toEqual([0, 1]);
    expect(integrate(fn('x^2'), 0, 3)).toBeCloseTo(9, 10);
    expect(roots(fn('1/x'), -1, 1)).toEqual([]);
    expect(inflections(fn('x^3'), -1, 2)[0].x).toBeCloseTo(0, 4);
  });
  it('sampling breaks at a pole', () => {
    const segs = sampleFunction(fn('1/x'), -1, 1, { yRange: [-10, 10] });
    expect(segs.length).toBe(2);
  });
});

describe('fits, interpolation and the abacus', () => {
  const pts = [[1, 2.1], [2, 3.9], [3, 6.2], [4, 7.8], [5, 10.1]];
  it('linear and power fits with R²', () => {
    const l = fit(pts, 'linear');
    expect(l.coef[1]).toBeCloseTo(1.99, 1);
    expect(l.r2).toBeGreaterThan(0.99);
    const p = fit([[1, 3], [2, 12], [3, 27]], 'power');
    expect(p.coef[0]).toBeCloseTo(3, 6); expect(p.coef[1]).toBeCloseTo(2, 6);
    expect(fit([[0, 1], [1, Math.E], [2, Math.E ** 2]], 'exp').coef[1]).toBeCloseTo(1, 6);
  });
  it('reads a series both ways, in log axes too', () => {
    const s = [[1, 10], [10, 100], [100, 1000]];
    expect(seriesFunction(s, { logx: true, logy: true })(31.6227766)).toBeCloseTo(316.227766, 4);
    expect(seriesInverse(s, 316.227766, { logx: true, logy: true })[0]).toBeCloseTo(31.6227766, 4);
    expect(seriesInverse([[0, 0], [1, 2], [2, 0]], 1)).toEqual([0.5, 1.5]);
  });
  it('a parameter between the drawn curves follows the whole family', () => {
    // y = p·x: exact for any p, the curves drawn for 100, 150, 200
    const fam = [100, 150, 200].map((p) => ({ p, f: (x) => p * x }));
    const r = familyValue(fam, 2, 125);
    expect(r.y).toBeCloseTo(250, 8);
    expect(familyValue(fam, 2, 250).y).toBeNull();
    expect(familyValue(fam, 2, 250, { extrapolate: true }).extrapolated).toBe(true);
    // y = x·p²: the spline beats the straight line between neighbours
    const fam2 = [100, 150, 200, 250].map((p) => ({ p, f: (x) => x * p * p / 1e4 }));
    const r2 = familyValue(fam2, 1, 125);
    expect(Math.abs(r2.y - 1.5625)).toBeLessThan(1e-9); // a quadratic trend, exactly
    expect(r2.spread).toBeGreaterThan(0);
  });
  it('a value with as many decimals as its uncertainty allows', () => {
    expect(withUncertainty(12.4137, 0.213, true)).toBe('12,41 ± 0,21');
    expect(withUncertainty(1234.5, 12)).toBe('1235 ± 12');
  });
});
