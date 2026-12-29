// The dependency graph checked against Python itself.
//
// Hundreds of random documents, each edited at random (a cell changed,
// inserted or deleted). For each, in Pyx's own kernel: run the old document,
// then run ONLY what the planner says on top of that namespace (with early
// cutoff) — and compare with a full run of the new document from scratch. Every name and every value must match.
// That is the planner's whole promise; this test is what keeps it.
// Skipped on a machine without Python.

import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { spawn } from 'node:child_process';
import { statSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { analyzePython } from '../js/editor/py-deps.js';
import { planRun, executePlan, setStarNames, unknownStarModules } from '../js/editor/dep-plan.js';
import { createExecState } from '../js/editor/exec-state.js';
import { KERNEL, python } from './kernel-file.js';

// Small deterministic PRNG so a failure can be reproduced from its seed.
function rng(seed) {
  let s = seed >>> 0;
  return () => { s = (s * 1664525 + 1013904223) >>> 0; return s / 2 ** 32; };
}

const NAMES = ['a', 'b', 'c', 'd', 'e', 'p', 'q', 'r', 's', 'u'];
function makeCell(r) {
  const pick = (arr) => arr[Math.floor(r() * arr.length)];
  const x = pick(NAMES), y = pick(NAMES), z = pick(NAMES), k = 1 + Math.floor(r() * 5);
  const t = [
    `${x} = ${k}`,
    `${x} = ${y} + ${k}`,
    `${x} = ${y} * ${z}`,
    `${x} += ${k}`,
    `${x} = ${x} + ${y}`,
    'lst = []',
    `lst.append(${y})`,
    `${x} = len(lst)`,
    `${x} = sum(lst)`,
    `def f(v):\n    return v * ${y}`,
    `${x} = f(${z})`,
    'def g():\n    lst.append(1)',
    'g()',
    `if ${y} > 3:\n    ${x} = 1\nelse:\n    ${x} = 2`,
    `for i in range(${y} % 3):\n    ${x} = i`,
    `${x} = random.random()`,
    `random.seed(${k})`,
    `${x}, ${y} = ${z}, ${k}`,
    `del ${x}`,
    `${x} = [q * ${y} for q in range(3)]`,
    `${x} = (lambda t: t + ${y})(1)`,
    'dd = {}',
    `dd['k'] = ${y}`,
    `${x} = dd.get('k', 0)`,
    `${x} = ${y} if ${z} else ${k}`,
    `def h(m):\n    m.append(${k})\n    return len(m)`,
    `${x} = h(lst)`,
    `${x} = sorted(lst)[:1]`,
    `${x} = max(${y}, ${z})`,
    // The same import in several cells (stable), a DIFFERENT module under the
    // same name (math vs cmath give different values), and `del` of it.
    'import math as mm',
    'import math as mm',
    'import cmath as mm',
    `${x} = mm.sqrt(${y} * ${y})`,
    'from math import sqrt as sq',
    `${x} = sq(${y} * 4)`,
    'del mm',
    // A star import (its names come from the kernel) — and `e`, which it
    // rebinds, is one of the document's own names too.
    'from math import *',
    `${x} = floor(${y} * pi)`,
  ];
  return pick(t);
}

const PRELUDE = 'import random\nimport math as mm\nfrom math import sqrt as sq\nrandom.seed(1)\na = b = c = d = e = p = q = r = s = u = 1\nlst = []\ndd = {}\ndef f(v):\n    return v\ndef g():\n    pass\ndef h(m):\n    return 0';

function makeCase(seed) {
  const r = rng(seed);
  const n = 3 + Math.floor(r() * 6);
  let nextKey = 0;
  const before = [{ key: `k${nextKey++}`, code: PRELUDE }];
  for (let i = 0; i < n; i++) before.push({ key: `k${nextKey++}`, code: makeCell(r) });
  const after = before.map((c) => ({ ...c }));
  const edits = 1 + Math.floor(r() * 2);
  for (let e = 0; e < edits; e++) {
    const op = r();
    const at = 1 + Math.floor(r() * (after.length - 1));
    if (op < 0.5 && after.length > 1) after[at] = { key: after[at].key, code: makeCell(r) };
    else if (op < 0.8) after.splice(at, 0, { key: `k${nextKey++}`, code: makeCell(r) });
    else if (after.length > 2) after.splice(at, 1);
  }
  return { before, after };
}

function startKernel() {
  const proc = spawn(python, ['-u', KERNEL], { stdio: ['pipe', 'pipe', 'ignore'], windowsHide: true });
  const waiting = new Map();
  let buf = '';
  let nextId = 1;
  proc.stdout.setEncoding('utf8');
  proc.stdout.on('data', (chunk) => {
    buf += chunk;
    let nl;
    while ((nl = buf.indexOf('\n')) >= 0) {
      const line = buf.slice(0, nl).trim();
      buf = buf.slice(nl + 1);
      if (!line) continue;
      const frame = JSON.parse(line);
      const done = waiting.get(frame.id);
      if (done) { waiting.delete(frame.id); done(frame); }
    }
  });
  const send = (req) => new Promise((resolve) => {
    const id = nextId++;
    waiting.set(id, resolve);
    proc.stdin.write(`${JSON.stringify({ id, ...req })}\n`);
  });
  return { send, close: () => { try { proc.stdin.end(); proc.kill(); } catch (_) { /* gone */ } } };
}

// The document's values, as one comparable string.
const SNAPSHOT = "repr(sorted((k, repr(v)) for k, v in globals().items() if not k.startswith('_') "
  + "and k not in ('random', 'In', 'Out', 'exit', 'quit', 'get_ipython') and not callable(v)))";

describe.skipIf(!python)('dependency graph vs. a full run, in the real kernel', () => {
  let k;
  beforeAll(() => { k = startKernel(); });
  afterAll(() => k && k.close());

  it('running only the planned cells gives the same namespace as running everything', async () => {
    const runAll = async (codes) => {
      let last = null;
      await k.send({ code: '', reset: true });
      for (const code of codes) {
        last = await k.send({ code, watch: [] });
        if (!last.ok) return null;
      }
      return last;
    };
    const snap = async () => (await k.send({ evals: [SNAPSHOT] })).evals[SNAPSHOT].value;
    let checked = 0, old = 0, executed = 0;
    for (let seed = 1; checked < 250 && seed < 4000; seed++) {
      const { before, after } = makeCase(seed);
      // Ground truth: the new document from scratch.
      if (!(await runAll(after.map((c) => c.code)))) continue;
      const full = await snap();
      // The old document, as the namespace the app would hold.
      const last = await runAll(before.map((c) => c.code));
      if (!last) continue;
      const prog = (cells) => cells.map((c) => ({ key: c.key, hash: c.code, info: analyzePython(c.code) }));
      // What star imports bind, asked of the kernel as the app does.
      const stars = unknownStarModules([...before, ...after].map((c) => analyzePython(c.code)));
      if (stars.length) {
        const r = await k.send({ starnames: stars });
        for (const [mod, names] of Object.entries(r.starnames || {})) setStarNames(mod, names);
      }
      const pb = prog(before);
      const imm = last.immutable || [];
      const planB = planRun({ program: pb, ran: new Map(), history: [], immutable: imm });
      const ran = new Map(pb.map((c, i) => [c.key, { hash: c.hash, D: planB.effects[i].D }]));
      const history = pb.map((c) => ({ key: c.key, hash: c.hash }));
      const pa = prog(after);
      const plan = planRun({ program: pa, ran, history, immutable: imm });
      if (plan.mode !== 'graph') await k.send({ code: '', reset: true });
      const out = await executePlan(plan, {
        run: (i, watch) => k.send({ code: after[i].code, watch }),
        forget: (names) => k.send({ forget: names }),
      });
      const inc = await snap();
      if (!out.ok || inc !== full) {
        throw new Error(`seed ${seed}: ${out.ok ? 'different values' : 'cell ' + out.failedAt + ' failed'}\nbefore:\n${before.map((c) => c.code).join('\n---\n')}\n\nafter:\n${after.map((c) => c.code).join('\n---\n')}\n\nplan ${JSON.stringify(plan.run)} seeds ${JSON.stringify([...(plan.seeds || [])])} forget ${JSON.stringify(plan.forget)} ran ${JSON.stringify(out.ran)}\ninc  ${inc}\nfull ${full}`);
      }
      checked++;
      executed += out.ran.length;
      let m = 0;
      while (m < before.length && m < after.length && before[m].code === after[m].code) m++;
      old += m === before.length ? after.length - m : after.length;
    }
    expect(checked).toBeGreaterThan(200);
    // It saves work over the old rule (re-run from the first changed cell when
    // everything above is untouched, otherwise everything).
    expect(executed).toBeLessThan(old * 0.85);
  }, 120000);
});

/* What only the running objects tell: names that share a list, iterators,
   functions that remember, options of a library, files one cell writes and
   another reads. Each document is compiled, one cell is changed, and it is
   compiled again the way run-python.js does it; the result must be the one a
   run from scratch gives. All of these once printed the OLD number. */
const V = 'class V:\n    T = 1\n    def __init__(s):\n        s.L = 1; s.q = []\n    def apply(s, k):\n        s.L += k';
const OBJECTS = {
  'two names, one list': [['l = [1]', 'm = l', 'm.append(2)', 'x = sum(l)'], 2, 'm.append(5)', 'x'],
  'a name that becomes another list': [['l = [1]', 'm = [7]', 'm.append(2)', 'x = sum(l)'], 1, 'm = l', 'x'],
  'the change is removed': [['l = [1]', 'm = l', 'm.append(2)', 'x = sum(l)'], 2, 'pass', 'x'],
  'a list inside a dict': [['d = {"a": {"q": 1}}', 'a = d["a"]', 'a["q"] = 2', 'x = d["a"]["q"]'], 2, 'a["q"] = 7', 'x'],
  'the variable of a loop': [['l = [[1], [2]]', 'for q in l:\n    q.append(3)', 'x = sum(map(sum, l))'], 1, 'for q in l:\n    q.append(8)', 'x'],
  'a loop inside a function': [[`${V}\nvs = [V(), V()]`, 'def load(k):\n    for v in vs:\n        v.L += k', 'load(3)', 'x = vs[0].L'], 2, 'load(4)', 'x'],
  'a comprehension': [['l = [[1], [2]]', '_z = [q.append(3) for q in l]', 'x = sum(map(sum, l))'], 1, '_z = [q.append(7) for q in l]', 'x'],
  'an attribute of an object': [[`${V}\nv = V()`, 'q = v.q', 'q.append(4)', 'x = sum(v.q)'], 2, 'q.append(9)', 'x'],
  'a method named like a harmless one': [[`${V}\nv = V()`, 'v.apply(10)', 'x = v.L'], 1, 'v.apply(20)', 'x'],
  'an attribute of the class': [[V, 'V.T = 2', 'v = V()', 'x = v.T'], 1, 'V.T = 3', 'x'],
  'a method kept in a name': [['l = []', 'add = l.append', 'add(3)', 'x = sum(l)'], 2, 'add(4)', 'x'],
  'a function with a memory': [['def f(k, seen=[]):\n    seen.append(k)\n    return sum(seen)', 'a = f(1)', 'x = f(2)'], 1, 'a = f(4)', 'x'],
  'a closure with a memory': [['def mk():\n    st = []\n    def add(k):\n        st.append(k)\n        return sum(st)\n    return add\nadd = mk()', 'a = add(1)', 'x = add(2)'], 1, 'a = add(4)', 'x'],
  'an iterator read twice': [['g = (i for i in range(10))', 'a = list(g)', 'x = len(list(g))'], 1, 'a = 0', 'x'],
  'cells that change places': [['a = 1', 'a = 2', 'x = a'], 'swap', '', 'x'],
  'a file another cell writes': [['open("datos.txt", "w").write("1")', 'x = int(open("datos.txt").read())'], 0, 'open("datos.txt", "w").write("22")', 'x'],
  'the working precision': [['import decimal\nfrom decimal import Decimal as D', 'decimal.getcontext().prec = 5', 'x = str(D(1) / D(3))'], 1, 'decimal.getcontext().prec = 9', 'x'],
  'an environment variable': [['import os', 'os.environ["PYX_T"] = "1"', 'from os import getenv\nx = getenv("PYX_T")'], 1, 'os.environ["PYX_T"] = "2"', 'x'],
};

describe.skipIf(!python)('objects shared between cells, in the real kernel', () => {
  let k;
  beforeAll(() => { k = startKernel(); });
  afterAll(() => k && k.close());
  const dir = mkdtempSync(join(tmpdir(), 'pyx-objects-'));
  const send = (req) => k.send({ cwd: dir, ...req });

  /** A compile's Python half (run-python.js), on the ledger `ns`. */
  async function compile(ns, cells, fresh = false) {
    const program = cells.map((c) => ({ key: c.key, hash: c.code, info: analyzePython(c.code) }));
    let plan = fresh ? null : ns.plan(program, { dir });
    if (!plan || plan.mode === 'full') {
      await send({ code: '', reset: true });
      ns.reset(dir);
      plan = ns.plan(program, { dir });
    }
    for (;;) {
      const out = await executePlan(plan, {
        forget: (names) => send({ forget: names }),
        dropped: (keys) => ns.drop(keys),
        run: async (i, watch) => {
          const res = await send({ code: cells[i].code, watch });
          ns.setFacts(res);
          if (res.ok) ns.record(cells[i].key, cells[i].code, dir, res.reads, plan.effects[i].D);
          else ns.fail(cells[i].key, plan.effects[i].D);
          return res;
        },
      });
      if (!ns.settle(out) && out.ok) return compile(ns, cells, true);
      const forced = ns.reads(program.filter((_, i) => !out.ran.includes(i)).map((p) => p.key))
        .filter((r) => Math.floor(statSync(r.path).mtimeMs) !== r.mtime || statSync(r.path).size !== r.size).map((r) => r.key);
      if (!out.ok || !out.ran.length || !forced.length) return out;
      plan = ns.plan(program, { dir, forced });
    }
  }
  const value = async (x) => (await send({ evals: [x] })).evals[x].value;

  it.each(Object.entries(OBJECTS))('%s', async (_, [codes, at, now, x]) => {
    const before = codes.map((code, i) => ({ key: `k${i}`, code }));
    const after = at === 'swap' ? [before[1], before[0], ...before.slice(2)]
      : before.map((c, i) => (i === at ? { ...c, code: now } : c));
    await compile(createExecState(), after, true);
    const want = await value(x);
    const ns = createExecState();
    await compile(ns, before, true);
    expect(await value(x)).not.toBe(want);
    await compile(ns, after);
    expect(await value(x)).toBe(want);
  }, 20000);

  it('a library option runs everything again only when it changes', async () => {
    const cells = ['import decimal\nn = 1', 'decimal.getcontext().prec = 5', 'a = n + 1', 'b = 7'].map((code, i) => ({ key: `k${i}`, code }));
    const ns = createExecState();
    await compile(ns, cells, true);
    expect((await compile(ns, cells.with(3, { key: 'k3', code: 'b = 8' }))).ran).toEqual([3]);
  });

  it('a \\py{} that changes a value says so', async () => {
    await send({ code: 'l = [1, 2]', reset: true });
    expect((await send({ evals: ['len(l)', 'df[["a"]].rename(columns={"a": "b"})'] })).impure).toBe(false);
    expect((await send({ evals: ['l.pop()'] })).impure).toBe(true);
  });
});
