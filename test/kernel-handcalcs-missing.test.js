// `import handcalcs.render` failed with a library installed: handcalcs 2 has no
// such module, and handcalcs 1 without IPython dies with a bare NameError. In
// both the cell has to offer the installation that does work (SetupDialog).
import { describe, it, expect } from 'vitest';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { KERNEL, python } from './kernel-file.js';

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

describe.skipIf(!python)('handcalcs that cannot typeset offers what to install', { timeout: 60000 }, () => {
  it('handcalcs 2: no handcalcs.render', () => {
    const e = importRender({ '__init__.py': '' });
    expect(e.module).toBe('handcalcs');
    expect(e.msg).toContain('versión 1');
  });

  it('handcalcs 1 without IPython', () => {
    const e = importRender({ '__init__.py': '', 'render.py': 'capture_output()\n' });
    expect(e.module).toBe('handcalcs');
    expect(e.msg).toContain('IPython');
  });
});
