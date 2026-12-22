// The drawing instruments' arithmetic (js/pdf/rulers-core.js): scales that stay
// readable at any zoom, and strokes that follow an edge or cross it.
import { describe, it, expect, beforeEach } from 'vitest';
import { setScale } from '../js/solid/stores/previewStore.js';
import {
  setInstruments, setOverlayEl, ticksAlong, pxPerUnit, sizeOf, rulerSnapStart, rulerStroke, rulerReading, UNITS, RULER_H,
} from '../js/pdf/rulers-core.js';

beforeEach(() => {
  setScale(1);
  setOverlayEl({ getBoundingClientRect: () => ({ left: 0, top: 0, width: 800, height: 600 }) });
  setInstruments([{ id: 1, kind: 'ruler', x: 100, y: 200, a: 0 }]);
});
const cm = (v) => 100 + v * pxPerUnit('cm');

describe('reglas del visor', () => {
  it('con cualquier zoom y unidad, los números no se pisan y cada uno está en su sitio', () => {
    for (const z of [0.1, 0.35, 0.6, 1, 2, 4]) {
      setScale(z);
      for (const u of Object.keys(UNITS)) {
        const marks = ticksAlong(sizeOf('ruler').L, u);
        const nums = marks.filter((m) => m.label != null);
        expect(nums[0].label).toBe(0);
        expect(nums.length).toBeGreaterThan(1);
        for (const m of nums) expect(m.x).toBeCloseTo(m.label * pxPerUnit(u), 1);
        const widest = String(nums[nums.length - 1].label).length * 6;
        for (let i = 1; i < nums.length; i++) expect(nums[i].x - nums[i - 1].x).toBeGreaterThan(widest);
        if (marks.length > 1) expect(marks[1].x).toBeGreaterThanOrEqual(4);
      }
    }
  });

  it('un trazo junto al borde lo sigue y dice cuánto mide', () => {
    const s = rulerStroke(rulerSnapStart(cm(1), 192), cm(4), 195);
    expect(s.pts[0]).toEqual([cm(1), 200]);
    expect(s.pts[1][1]).toBe(200);
    expect(s.text).toBe('3.00 cm · 0.0°');
    const exact = rulerStroke(rulerSnapStart(cm(1.04), 200 + RULER_H + 5), cm(4.03), 262, true);
    expect(exact.pts[0][0]).toBeCloseTo(cm(1), 3); // 2 mm lines at this zoom
    expect(exact.text).toMatch(/^3\.00 cm/);
  });

  it('si se aparta del borde es una marca transversal, en la raya más próxima', () => {
    expect(rulerReading(cm(3.03), 195)).toBe('3.00 cm');
    const s = rulerStroke(rulerSnapStart(cm(3.03), 195), cm(3.2), 170);
    expect(s.pts[0][0]).toBeCloseTo(cm(3), 3);
    expect(s.pts[1][0]).toBeCloseTo(cm(3), 3);
    expect([s.pts[0][1], s.pts[1][1]]).toEqual([200, 170]);
    expect(s.text).toBe('3.00 cm');
  });

  it('en el transportador: arcos de más de 180° y marcas en el grado', () => {
    setInstruments([{ id: 1, kind: 'protractor', x: 300, y: 300, a: 0 }]);
    const r = sizeOf('protractor').R;
    const at = (deg, d = 0) => [300 + (r + d) * Math.cos(deg * Math.PI / 180), 300 - (r + d) * Math.sin(deg * Math.PI / 180)];
    const arc = rulerSnapStart(...at(0));
    let s;
    for (let a = 10; a <= 200; a += 10) s = rulerStroke(arc, ...at(a));
    expect(s.text).toMatch(/^200\.0°/);
    s = rulerStroke(rulerSnapStart(...at(45.3, 3)), ...at(45.3, 40));
    expect(s.text).toBe('45.0°');
    expect(s.pts).toHaveLength(2);
  });
});
