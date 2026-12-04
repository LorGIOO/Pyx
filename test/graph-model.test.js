import { describe, it, expect } from 'vitest';
import { newModel, parseInput, writeGraphFile, readGraphFile, evaluate, isGraphText } from '../js/graph/graph-model.js';

function build(lines) {
  const m = newModel();
  for (const l of lines) {
    const r = parseInput(l, m);
    if (r.kind === 'var') m.vars[r.name] = r.value; else m.objects.push(r.object);
  }
  return m;
}

describe('the input bar', () => {
  it('functions, sliders, points, data, commands', () => {
    const m = build(['m = 2', 'n = 1 [0, 5]', 'f(x) = m x + n', 'g(x) = x^2 [0, 3]', 'A = (1, f(1))', 'datos = {(1,2.1), (2,3.9), (3,6.2)}', 'Ajuste(datos, lineal)', 'x = 2', 'c(t) = (cos(t), sin(t))']);
    expect(m.vars.m.value).toBe(2);
    expect(m.vars.n).toMatchObject({ value: 1, min: 0, max: 5 });
    expect(m.objects.map((o) => o.kind)).toEqual(['function', 'function', 'point', 'data', 'fit', 'vline', 'parametric']);
    expect(m.objects[1].domain).toEqual([0, 3]);
    const ev = evaluate(m);
    expect(ev.fns.f(3)).toBe(7);
    expect(ev.items[2].at()).toEqual([1, 3]);
    expect(ev.items[4].fit.r2).toBeGreaterThan(0.99);
  });
});

describe('one .tikz file: pgfplots for anyone, the model for Pyx', () => {
  it('round-trips the model and the image, and keeps the own code', () => {
    const m = build(['f(x) = 2x^2 - 3', 'datos = {(1,2), (2,3)}']);
    m.own = '\\node at (axis cs:0,0) {hola};';
    const txt = writeGraphFile(m, 'iVBORw0KGgo'.repeat(30), null, { name: 'perfil' });
    expect(isGraphText(txt)).toBe(true);
    expect(txt).toMatch(/\\begin\{axis\}\[\n  pyx base,/);
    expect(txt).toMatch(/\\addplot\+\[no marks, smooth, domain=-5:5, samples=161\] \{.*x.*\};/);
    expect(txt).toContain('\\pgfkeysifdefined{/pgfplots/pyx base/.@cmd}');
    const back = readGraphFile(txt);
    expect(back.model.objects.length).toBe(2);
    expect(back.image).toBe('iVBORw0KGgo'.repeat(30));
    expect(back.model.own).toBe('\\node at (axis cs:0,0) {hola};');
  });
});
