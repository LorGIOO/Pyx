// The explanation of an underlined problem (LaTeX, Python, ChkTeX,
// LanguageTool, the compile), on hover — under the editor's hover rule
// (hover-policy.js) instead of @codemirror/lint's own box, which opened at
// 300 ms over whatever you were writing. The linters keep underlining; their
// own box is turned off with `noLintBox` in their config.

import { forEachDiagnostic } from '@codemirror/lint';
import { politeHover } from './hover-policy.js';
import { grammarInfoAt } from './spellcheck.js';

/** For a linter's config: its own box never opens (this one does). */
export const noLintBox = { tooltipFilter: () => [] };

const SEV_ORDER = { error: 0, warning: 1, info: 2, hint: 3 };

export function diagnosticsAt(state, pos) {
  const found = [];
  forEachDiagnostic(state, (d, from, to) => {
    if (from <= pos && pos <= to && (from < to || pos === from)) found.push({ d, from, to });
  });
  return found.sort((a, b) => (SEV_ORDER[a.d.severity] ?? 9) - (SEV_ORDER[b.d.severity] ?? 9));
}

export const lintHover = politeHover((view, pos) => {
  const found = diagnosticsAt(view.state, pos);
  // a grammar or style finding (blue / dotted underline), with its fix
  let g = null;
  try { g = grammarInfoAt(view, pos); } catch (_) { g = null; }
  if (g) {
    const es = !/^en/.test(document.documentElement.lang || 'es');
    found.push({
      from: g.from, to: g.to,
      d: {
        severity: 'info', message: g.message, source: es ? 'Redacción' : 'Writing',
        actions: g.fix != null ? [{ name: g.fix === '' ? (es ? 'Quitar' : 'Remove') : `«${g.fix}»`, apply: (v, a, b) => v.dispatch({ changes: { from: a, to: b, insert: g.fix } }) }] : [],
      },
    });
  }
  if (!found.length) return null;
  const from = Math.min(...found.map((f) => f.from)), to = Math.max(...found.map((f) => f.to));
  return {
    pos: from,
    end: to,
    create() {
      const dom = document.createElement('div');
      dom.className = 'cm-pyx-lint';
      for (const { d, from: a, to: b } of found.slice(0, 4)) {
        const row = document.createElement('div');
        row.className = `cm-pyx-lint-row is-${d.severity || 'info'}`;
        const msg = document.createElement('span');
        msg.className = 'cm-pyx-lint-msg';
        msg.textContent = d.message;
        row.appendChild(msg);
        if (d.source) {
          const s = document.createElement('span');
          s.className = 'cm-pyx-lint-src';
          s.textContent = d.source;
          row.appendChild(s);
        }
        for (const act of d.actions || []) {
          const btn = document.createElement('button');
          btn.type = 'button';
          btn.className = 'cm-pyx-lint-act';
          btn.textContent = act.name;
          btn.addEventListener('mousedown', (e) => { e.preventDefault(); act.apply(view, a, b); });
          row.appendChild(btn);
        }
        dom.appendChild(row);
      }
      if (found.length > 4) {
        const more = document.createElement('div');
        more.className = 'cm-pyx-lint-more';
        more.textContent = `+${found.length - 4}`;
        dom.appendChild(more);
      }
      return { dom };
    },
  };
});
