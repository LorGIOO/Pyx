// The Python kernel as the app runs it: the chapters of src-tauri/python/kernel
// joined into one script (the same join as src-tauri/src/kernel.rs), and the
// Python that runs it (undefined on a machine without one: those tests skip).
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, readdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const dir = join(process.cwd(), 'src-tauri', 'python', 'kernel'); // vitest runs from the repo
const source = readdirSync(dir).filter((f) => f.endsWith('.py')).sort().map((f) => readFileSync(join(dir, f), 'utf8')).join('');

export const KERNEL = join(tmpdir(), `pyx_kernel_test_${createHash('sha1').update(source).digest('hex')}.py`);
if (!existsSync(KERNEL)) {
  const part = `${KERNEL}.${process.pid}-${Math.random().toString(36).slice(2)}`; // test files run at once: never a half-written script
  writeFileSync(part, source);
  renameSync(part, KERNEL);
}

/** The first Python where `code` runs without an error. */
export const pythonWith = (code) => ['python', 'python3', 'py'].find((exe) => spawnSync(exe, ['-c', code]).status === 0);
export const python = pythonWith('import sys; assert sys.version_info >= (3, 8)');
