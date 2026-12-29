// `import handcalcs.render` with a library installed: handcalcs 2 has no such
// module and does not need it; handcalcs 1 without IPython dies with a bare
// NameError, and the cell has to offer what is missing (SetupDialog).
import { describe, it, expect } from 'vitest';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { KERNEL, python, pythonWith } from './kernel-file.js';

function importRender(files) {
  const lib = mkdtempSync(join(tmpdir(), 'pyx-lib-'));
  mkdirSync(join(lib, 'handcalcs'));
  for (const [name, text] of Object.entries(files)) writeFileSync(join(lib, 'handcalcs', name), text);
  const r = spawnSync(python, ['-u', KERNEL], {
    input: `${JSON.stringify({ id: 1, code: 'import handcalcs.render' })}\n`,
    env: { ...process.env, PYTHONPATH: lib }, encoding: 'utf8',
  });
  const frame = r.stdout.split('\n').filter((l) => l.startsWith('{')).map((l) => JSON.parse(l)).find((f) => f.id === 1 && 'ok' in f);
  return frame.error;
}

describe.skipIf(!python)('the handcalcs there is', { timeout: 60000 }, () => {
  it('handcalcs 2 has no handcalcs.render: the import still works', () => {
    expect(importRender({ '__init__.py': 'class HandCalcs: pass\n' })).toBe(null);
  });

  it('handcalcs 1 without IPython', () => {
    const e = importRender({ '__init__.py': '', 'render.py': 'capture_output()\n' });
    expect(e.module).toBe('IPython');
  });
});

// Version 2 typesets through its own renderer, into the same `\\[ aligned \\]`
// blocks version 1 writes. Skipped where handcalcs 2 is not installed.
const python2 = pythonWith('import handcalcs.parsing');
describe.skipIf(!python2)('handcalcs 2', { timeout: 60000 }, () => {
  it('%%render composes the cell and leaves its variables', () => {
    const codes = ['import handcalcs.render', '%%render\n# Datos\na = 2\na = a + 1\nb = a**2', 'b', '%%render\nc = 1\nd = c/0'];
    const r = spawnSync(python2, ['-u', KERNEL], { input: codes.map((code, i) => `${JSON.stringify({ id: i + 1, code })}\n`).join(''), encoding: 'utf8' });
    const f = r.stdout.split('\n').filter((l) => l.startsWith('{')).map((l) => JSON.parse(l)).filter((x) => x.id && 'ok' in x);
    expect(f[1].render).toMatch(/^Datos|\\noindent Datos/);
    expect(f[1].render).toContain('\\[\n\\begin{aligned}');
    expect(f[1].render).toContain('a + 1 = 2 + 1 = 3'); // what it was worth on that line
    expect(f[1].render).not.toContain('hcfit');
    expect(f[2].result).toBe('9');
    expect(f[3].error.line).toBe(3);
  });
});
