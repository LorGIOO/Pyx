import { describe, it, expect } from 'vitest';
import { analyzeScope, callContext, staticPython, memberOptions } from '../js/editor/py-complete.js';

const code = `import numpy as np
import pandas as pd
import matplotlib.pyplot as plt
from pyx import figtex
df = pd.DataFrame({"a": [1, 2]})
L = 5.0
cargas = [1, 2, 3]
fig, ax = plt.subplots(figsize=(6, 4))
def area(b, h=1):
    return b * h
x = np.linspace(0, L, 50)
nombre = "viga"
`;

const order = (r) => [...r.options].sort((a, b) => (b.boost || 0) - (a.boost || 0)).map((o) => o.label);

describe('py-complete', () => {
  const scope = analyzeScope(code, 0, 12);
  it('lee imports, tipos y funciones', () => {
    expect(scope.imports.get('np')).toBe('numpy');
    expect(scope.imports.get('plt')).toBe('matplotlib.pyplot');
    expect(scope.vars.get('df').type).toBe('DataFrame');
    expect(scope.vars.get('ax').type).toBe('Axes');
    expect(scope.vars.get('fig').type).toBe('Figure');
    expect(scope.vars.get('x').type).toBe('ndarray');
    expect(scope.vars.get('nombre').type).toBe('str');
    expect(scope.vars.get('area').params).toEqual(['b', 'h']);
  });
  it('dentro de print( salen primero las variables', () => {
    const r = staticPython({ scope, before: 'print(', stmtBefore: 'print(', word: '' });
    const top = order(r).slice(0, 8);
    expect(r.options.map((o) => o.label)).toContain('sep=');
    expect(top).not.toContain('b');
    expect(top.some((l) => ['L', 'x', 'df', 'cargas', 'nombre'].includes(l))).toBe(true);
    expect(top).not.toContain('for');
  });
  it('argumentos de plt.plot y de funciones propias', () => {
    const r = staticPython({ scope, before: 'plt.plot(x, y, ', stmtBefore: 'plt.plot(x, y, ', word: '' });
    expect(order(r)[0]).toBe('label=');
    const r2 = staticPython({ scope, before: 'area(2, ', stmtBefore: 'area(2, ', word: '' });
    expect(r2.options.map((o) => o.label)).toContain('h=');
    const r3 = staticPython({ scope, before: 'figtex("f", ', stmtBefore: 'figtex("f", ', word: '' });
    expect(r3.options.map((o) => o.label)).toContain('caption=');
  });
  it('miembros tras el punto según el tipo', () => {
    expect(memberOptions('np', scope).map((o) => o.label)).toContain('linspace');
    expect(memberOptions('df', scope).map((o) => o.label)).toContain('groupby');
    expect(memberOptions('ax', scope).map((o) => o.label)).toContain('set_xlabel');
    expect(memberOptions('nombre', scope).map((o) => o.label)).toContain('upper');
  });
  it('pr → print primero', () => {
    const r = staticPython({ scope, before: 'pr', stmtBefore: 'pr', word: 'pr' });
    const pr = order(r).filter((l) => l.startsWith('pr'));
    expect(pr[0]).toBe('print');
  });
  it('callContext entre líneas y kwargs dados', () => {
    const c = callContext('plt.plot(x,\n   y, label="a", ');
    expect(c.callee).toBe('plt.plot');
    expect(c.given.has('label')).toBe(true);
    expect(callContext('def f(a, ')).toBe(null);
    expect(callContext('y = 3')).toBe(null);
  });
});
