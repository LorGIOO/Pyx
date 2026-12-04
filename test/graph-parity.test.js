// The graph's numbers are the same in the app (graph-math.js) and in Python
// (src-tauri/python/pyx_graph.py, `from pyx import grafico`): series read
// with each interpolation, and a family (abacus) between its curves.
import { describe, it, expect } from 'vitest';
import { execFileSync } from 'child_process';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { Text } from '@codemirror/state';
import { seriesFunction, familyValue } from '../js/graph/graph-math.js';
import { newModel, writeGraphFile } from '../js/graph/graph-model.js';
import { dataRuns } from '../js/editor/graph-data-fold.js';

let py = null;
try { execFileSync('python3', ['-c', 'pass']); py = 'python3'; } catch (_) { py = null; }

describe('gráficos: Python = app', () => {
  it.skipIf(!py)('series y familia dan lo mismo', () => {
    const pts = [[0, 1], [1, 3], [2, 2.5], [4, 7], [5, 6]];
    const xs = [0.5, 1.7, 3.3, 4.6];
    const m = newModel();
    for (const k of ['linear', 'monotone', 'spline']) m.objects.push({ id: k, kind: 'data', name: k, points: pts, interp: k });
    for (const p of [100, 150, 200, 300]) m.objects.push({ id: `h${p}`, kind: 'function', name: `h${p}`, expr: `(${p}/100)^1.3 sqrt(x)`, param: p });
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pyxg-'));
    const file = path.join(dir, 'g.tikz');
    fs.writeFileSync(file, writeGraphFile(m, null, null, { name: 'g' }));
    const out = JSON.parse(execFileSync(py, ['-I', '-c', `
import sys, json; sys.path.insert(0, ${JSON.stringify(path.resolve('src-tauri/python'))})
from pyx_graph import grafico
g = grafico(${JSON.stringify(file)})
r = {k: [g.y(x, k) for x in ${JSON.stringify(xs)}] for k in ['linear', 'monotone', 'spline']}
r['fam'] = [g.y(2, p=p) for p in [120, 175, 260]]
r['x'] = g.x(5, 'linear')
print(json.dumps(r))`]).toString());
    for (const k of ['linear', 'monotone', 'spline']) {
      const f = seriesFunction(pts, { method: k });
      xs.forEach((x, i) => expect(out[k][i]).toBeCloseTo(f(x), 10));
    }
    const curves = [100, 150, 200, 300].map((p) => ({ p, f: (x) => (p / 100) ** 1.3 * Math.sqrt(x) }));
    [120, 175, 260].forEach((p, i) => expect(out.fam[i]).toBeCloseTo(familyValue(curves, 2, p).y, 10));
    expect(out.x.length).toBe(1);
    expect(out.x[0]).toBeCloseTo(2 + 2 * 2.5 / 4.5, 6);
    fs.rmSync(dir, { recursive: true, force: true });
  });
});

describe('datos del gráfico en el editor', () => {
  it('agrupa las líneas %#pyx en un bloque', () => {
    const doc = Text.of(['% cabecera', '%#pyxgraph {"a":', '%#pyxgraph 1}', '%#pyximage AAAA', '\\begin{tikzpicture}', '%#pyxgraph x']);
    const runs = dataRuns(doc);
    expect(runs.map((r) => r.lines)).toEqual([3, 1]);
    expect(doc.sliceString(runs[0].from, runs[0].to).split('\n')[0]).toBe('%#pyxgraph {"a":');
  });
});
