/* The optional AI help of the Word export.
 *
 * The export checks itself against the compiled PDF; the model is asked only
 * about what is left: commands the converter does not know, and formulas,
 * tables or bibliography entries that do not match. Nothing it answers is
 * trusted: each piece is applied, checked against the PDF again, and kept only
 * if Word then matches better. A failure is a note, never a lost export. */
import { reviewFaults } from './docx/review-check.js';
import { t } from '../core/i18n.js';

const SILENCE = 180000; // ms without a single new word before giving up
const BATCH = 6000; // characters per question: what a small local model can hold

const cancelled = () => Object.assign(new Error('cancelled'), { cancelled: true });
const clip = (s, n) => { s = String(s ?? ''); return s.length > n ? `${s.slice(0, n)}…` : s; };

/** Ask the model chosen in the «IA» panel once, without tools; its whole answer. */
export async function askModel(system, user, signal) {
  const { chatConfig } = await import('../ai/chat-store.js');
  const c = chatConfig();
  if (!c.base || !c.model) throw new Error(t('no hay ningún modelo elegido en el panel «IA»', 'no model is chosen in the «AI» panel'));
  const { runTurn } = await import('../ai/chat.js');
  // the request itself is stopped, not only no longer waited for
  const own = new AbortController();
  const stop = () => own.abort();
  if (signal) signal.addEventListener('abort', stop, { once: true });
  let timer = setTimeout(stop, SILENCE);
  let text = '';
  const messages = [{ role: 'system', content: system }, { role: 'user', content: user }];
  try {
    await runTurn({
      base: c.base, model: c.model, apiKey: c.key || '', messages, name: 'Word', signal: own.signal, tools: false,
      cb: { onText: (x) => { text = x; clearTimeout(timer); timer = setTimeout(stop, SILENCE); } },
    });
  } catch (e) {
    if (!own.signal.aborted) throw e;
  } finally {
    clearTimeout(timer);
    if (signal) signal.removeEventListener('abort', stop);
  }
  if (signal && signal.aborted) throw cancelled();
  if (own.signal.aborted) throw new Error('timeout');
  return text;
}

/** An AI failure in words a person understands (the server's own message kept). */
export function aiErrorText(e) {
  const m = String((e && e.message) || e || '');
  const said = clip(m, 120);
  if (/timeout|timed out|tiempo/i.test(m)) return t('no respondió a tiempo', 'it did not answer in time');
  if (/^40[13]\b/.test(m)) return t(`la clave o el acceso no son válidos (${said})`, `the key or access is not valid (${said})`);
  if (/^404\b/.test(m)) return t(`el modelo o la dirección no existen (${said})`, `the model or address does not exist (${said})`);
  if (/^429\b/.test(m)) return t('el proveedor limitó las peticiones; prueba más tarde', 'the provider is rate-limiting; try later');
  if (/connect|refused|network|fetch|ECONN|dns/i.test(m)) return t(`no se pudo conectar con el modelo (${said})`, `could not reach the model (${said})`);
  return clip(m, 200) || t('error desconocido', 'unknown error');
}

/* ---------------- reading the answers ---------------- */

/** The answer without what a reasoning model thinks aloud. */
const spoken = (s) => String(s || '').replace(/<think(?:ing)?>[\s\S]*?<\/think(?:ing)?>/gi, '').trim();

/** The end of the balanced group that opens at `i` (one past it), or -1. */
function groupEnd(s, i, open = '{', close = '}') {
  let depth = 0;
  for (let k = i; k < s.length; k++) {
    if (s[k] === '\\') k++;
    else if (s[k] === open) depth++;
    else if (s[k] === close && --depth === 0) return k + 1;
  }
  return -1;
}

/** The definitions in an answer, each whole and apart: only of the names asked
 *  about, and never one that calls itself. */
export function parseDefinitions(answer, asked) {
  const s = spoken(answer);
  const out = new Map();
  const re = /\\(?:(?:re)?newcommand|providecommand|DeclareRobustCommand|(re)?newenvironment|def|(?:New|Renew|Provide|Declare)DocumentCommand|(?:New|Renew|Provide|Declare)DocumentEnvironment)\b\*?/g;
  for (let m; (m = re.exec(s));) {
    const env = /environment/i.test(m[0]);
    const doc = /Document/.test(m[0]);
    const rest = s.slice(re.lastIndex);
    const nm = (env ? /^\s*\{([^{}\s]+)\}/ : /^\s*(?:\{\s*\\([A-Za-z@]+|.)\s*\}|\\([A-Za-z@]+|.))/).exec(rest);
    if (!nm) continue;
    const name = nm[1] || nm[2];
    let i = re.lastIndex + nm[0].length, args = '';
    if (m[0] === '\\def') { args = /^[^{]*/.exec(s.slice(i))[0]; i += args.length; }
    let groups = (env ? 2 : 1) + (doc ? 1 : 0), body = '';
    while (groups && i >= 0) {
      const gap = /^\s*/.exec(s.slice(i))[0].length;
      const opt = s[i + gap] === '[';
      if (!opt && s[i + gap] !== '{') break;
      const end = opt ? groupEnd(s, i + gap, '[', ']') : groupEnd(s, i + gap);
      if (end < 0) break;
      body += s.slice(i + gap, end);
      i = end;
      if (!opt) groups--;
    }
    if (groups) continue; // cut short
    re.lastIndex = i;
    if (!asked.has(env ? `env:${name}` : name)) continue;
    const self = env ? body.includes(`\\begin{${name}}`) : new RegExp(`\\\\${name.replace(/\W/g, '\\$&')}(?![A-Za-z@])`).test(body);
    if (self) continue;
    const head = m[0] === '\\def' ? `\\def\\${name}${args}`
      : `\\${doc ? 'RenewDocument' : 'renew'}${env ? (doc ? 'Environment' : 'environment') : (doc ? 'Command' : 'command')}{${env ? '' : '\\'}${name}}`;
    out.set(env ? `env:${name}` : name, head + body);
  }
  return [...out.values()];
}

/** The corrected pieces in an answer («### T1» and its LaTeX), by key. */
export function parseFixes(answer, items) {
  const out = {};
  const parts = spoken(answer).split(/^[ \t>*]*#{1,6}[ \t]*\**([MTB]\d+)\b[^\n]*$/m);
  for (let k = 1; k + 1 < parts.length; k += 2) {
    const it = items.find((i) => i.id === parts[k]);
    if (!it) continue;
    let latex = parts[k + 1].trim();
    const fence = /```[a-z]*[ \t]*\n?([\s\S]*?)```/i.exec(latex);
    if (fence) latex = fence[1].trim();
    if (it.kind === 'M') {
      latex = latex.replace(/^\\begin\{(?:equation|displaymath|math)\*?\}|\\end\{(?:equation|displaymath|math)\*?\}$/g, '')
        .replace(/^\$+|\$+$/g, '').replace(/^\\[[(]|\\[\])]$/g, '').trim();
    } else if (it.kind === 'T') {
      // the body was asked for, the whole tabular came
      const whole = /\\begin\{(tabular[xy*]?|longtable|array|tblr)\}([\s\S]*)\\end\{\1\}/.exec(latex);
      if (whole) {
        let body = whole[2].trimStart();
        while (/^[[{]/.test(body)) {
          const end = body[0] === '[' ? groupEnd(body, 0, '[', ']') : groupEnd(body, 0);
          if (end < 0) break;
          body = body.slice(end).trimStart();
        }
        latex = body.trim();
      }
    }
    if (latex && latex !== 'OK' && latex !== it.body.trim()) out[it.key] = latex;
  }
  return out;
}

/* ---------------- the questions ---------------- */

/** Items in groups whose texts fit one question. */
function batches(items) {
  const out = [];
  let size = Infinity;
  for (const it of items) {
    if (size + it.text.length > BATCH) { out.push([]); size = 0; }
    out[out.length - 1].push(it);
    size += it.text.length;
  }
  return out;
}

const DEFS = 'Eres un experto en LaTeX. Un conversor de LaTeX a Word no conoce algunas órdenes. Para cada una escribe una definición equivalente que use solo LaTeX estándar (\\textbf, \\textit, \\textcolor, \\colorbox, \\fbox, \\section, \\par, tabular, itemize…), con los mismos argumentos, que produzca el mismo texto visible y un aspecto parecido. Las que no muestran nada, vacías con sus argumentos. Responde SOLO con un bloque ```latex con \\newcommand o \\newenvironment, una definición por orden, sin explicaciones.';

const FIXES = [
  'Eres los ojos de una exportación de LaTeX a Word. El PDF compilado es la referencia: Word debe mostrar lo mismo.',
  'Cada elemento trae lo que imprime el PDF (si se encontró), su LaTeX, lo que sale en Word y los fallos que vio el programa.',
  'Para cada elemento escribe un LaTeX equivalente, con órdenes estándar (amsmath, tabular, \\multicolumn, \\textbf…), que el conversor entienda y que dé lo que imprime el PDF.',
  'Reglas: no cambies textos, números ni unidades; quita las macros propias sustituyéndolas por lo que producen; fórmula = solo su contenido, sin $ ni \\[ ; tabla = solo el cuerpo del tabular, sin \\begin ni \\end, una fila por línea terminada en \\\\ ; bibliografía = la entrada completa tal como empieza.',
  'Responde SOLO así, un bloque por elemento que sepas corregir, sin explicaciones ni ```:',
  '### T1', '<LaTeX>', '### M3', '<LaTeX>',
  'Si no sabes corregir uno, no lo pongas.',
].join('\n');

const unknownItem = (u) => ({ text: `- ${u.env ? `entorno ${u.name}` : `\\${u.name}`} (${u.count}×)\n  uso: ${clip(u.sample, 300)}${u.def ? `\n  definición: ${clip(u.def, 600)}` : ''}` });

/** A wrong item as the model reads it; `prev`, an earlier try that failed. */
function faultItem(x, id, prev) {
  const indent = (s) => String(s).trim().replace(/\n/g, '\n    ');
  const what = x.kind === 'M' ? `fórmula${x.display ? ' destacada' : ''}` : x.kind === 'T' ? `tabla (columnas: ${x.spec})` : 'entrada de bibliografía';
  const lines = [`### ${id} ${what}`];
  if (x.pdf) lines.push(`PDF (correcto):\n    ${indent(clip(x.pdf, 1500))}`);
  lines.push(`LaTeX:\n    ${indent(clip(x.body, x.kind === 'T' ? 2500 : 700))}`);
  lines.push(`Word:\n    ${indent(clip(shownBy(x) ?? '(no se pudo convertir)', 1500))}`);
  lines.push(`Fallos: ${x.miss.join('; ')}`);
  if (prev) lines.push(`Ya se probó este LaTeX y no sirvió (Word mostró «${clip(prev.shown ?? '', 300)}»):\n    ${indent(clip(prev.latex, 800))}`);
  return { id, key: x.key, kind: x.kind, body: x.body, text: lines.join('\n') };
}

const shownBy = (x) => (x.kind === 'T' ? x.grid && x.grid.map((r) => `| ${r.join(' | ')} |`).join('\n') : x.shown);
const wrongIn = (faults) => [...faults.values()].filter((x) => x.score > 0);
/** The wrong items worth a question: a piece cut short could not be put back whole. */
const pickable = (faults) => {
  const bad = wrongIn(faults).filter((x) => x.body.length <= (x.kind === 'T' ? 2500 : 700));
  return [...bad.filter((x) => x.kind === 'T').slice(0, 15), ...bad.filter((x) => x.kind === 'M').slice(0, 40), ...bad.filter((x) => x.kind === 'B').slice(0, 30)];
};

/* ---------------- the help ---------------- */

/** Improve a finished conversion (`res`, from exportDocx) with the model.
 *  ask(system, user, signal) → its answer; say(label, fraction) → progress.
 *  Answers the best conversion got, its notes among the warnings. */
export async function improveWithAi(res, { ask, signal = null, say = () => {} }) {
  const notes = [];
  let failed = null;
  const stop = () => { if (signal && signal.aborted) throw cancelled(); };
  /** Every group asked in turn; what was answered before a failure is kept. */
  const askAll = async (system, items, read) => {
    for (const group of batches(items)) {
      if (failed) return;
      stop();
      const user = group.map((i) => i.text).join('\n\n');
      try {
        // an empty answer happens with small models: once more
        const answer = spoken(await ask(system, user, signal)) || spoken(await ask(system, user, signal));
        if (!answer) throw new Error(t('respondió vacío', 'it answered nothing'));
        read(answer, group);
      } catch (e) {
        stop();
        if (e && e.cancelled) throw e;
        failed = e || new Error('');
      }
    }
  };
  /** The conversion again with something changed; null if that breaks it. */
  const redo = async (change) => {
    stop();
    try { return await res.redo(change); } catch (e) { if (e && e.cancelled) throw e; stop(); return null; }
  };

  let best = res, faults = reviewFaults(res.review), definitions = [];
  const unknown = (res.unknown || []).slice(0, 40);
  if (unknown.length) {
    say(t(`consultando a la IA (${unknown.length} órdenes desconocidas)…`, `asking the AI (${unknown.length} unknown commands)…`), 0.62);
    const asked = new Set(unknown.map((u) => (u.env ? `env:${u.name}` : u.name)));
    const defs = [];
    await askAll(DEFS, unknown.map(unknownItem), (answer) => defs.push(...parseDefinitions(answer, asked)));
    const again = defs.length ? await redo({ definitions: defs }) : null;
    const now = again && reviewFaults(again.review);
    if (again && again.unknown.length < res.unknown.length && wrongIn(now).length <= wrongIn(faults).length) {
      best = again; faults = now; definitions = defs;
    }
    notes.push(t(`La IA ayudó con ${res.unknown.length - best.unknown.length} de ${res.unknown.length} órdenes desconocidas.`, `The AI helped with ${res.unknown.length - best.unknown.length} of ${res.unknown.length} unknown commands.`));
  }

  const before = wrongIn(faults).length;
  let fixes = {};
  const tried = {};
  for (let round = 0; round < 2 && !failed; round++) {
    const pick = pickable(faults);
    if (!pick.length) break;
    say(t(`la IA revisa ${pick.length} elementos que no coinciden con el PDF (ronda ${round + 1})…`, `the AI reviews ${pick.length} items that do not match the PDF (round ${round + 1})…`), 0.7 + round * 0.12);
    const got = {};
    await askAll(FIXES, pick.map((x, k) => faultItem(x, `${x.kind}${k + 1}`, tried[x.key])), (answer, group) => Object.assign(got, parseFixes(answer, group)));
    if (!Object.keys(got).length) break;
    say(t('comprobando con el PDF lo que corrigió la IA…', 'checking the AI corrections against the PDF…'), 0.78 + round * 0.12);
    const again = await redo({ definitions, fixes: { ...fixes, ...got } });
    if (!again) break;
    const now = reviewFaults(again.review);
    // a correction stays only when its item has fewer faults than before
    const good = {};
    for (const [key, latex] of Object.entries(got)) {
      const was = faults.get(key), is = now.get(key);
      if (is && is.score < was.score) good[key] = latex;
      else tried[key] = { latex, shown: is && shownBy(is) };
    }
    if (!Object.keys(good).length) continue;
    const all = Object.keys(good).length === Object.keys(got).length;
    const clean = all ? again : await redo({ definitions, fixes: { ...fixes, ...good } });
    if (!clean) break;
    fixes = { ...fixes, ...good };
    best = clean;
    faults = all ? now : reviewFaults(clean.review);
  }

  if (failed) notes.unshift(`${t('La IA no pudo terminar de ayudar', 'The AI could not finish helping')}: ${aiErrorText(failed)}. ${t('El documento se guarda igualmente.', 'The document is saved all the same.')}`);
  const left = wrongIn(faults);
  if (res.review && !before) notes.push(t('Comprobado con el PDF: fórmulas, tablas y bibliografía coinciden.', 'Checked against the PDF: formulas, tables and bibliography match.'));
  else if (before) {
    notes.push(t(`La IA corrigió ${before - left.length} de ${before} elementos que no coincidían con el PDF (cada corrección, comprobada).`, `The AI fixed ${before - left.length} of ${before} items that did not match the PDF (each fix checked).`));
    if (left.length) {
      const name = (x) => `${x.kind === 'M' ? t('fórmula', 'formula') : x.kind === 'T' ? t('tabla', 'table') : t('bibliografía', 'bibliography')} «${clip(x.body.replace(/\s+/g, ' ').trim(), 50)}»: ${x.miss[0]}`;
      notes.push(t(`Siguen sin coincidir con el PDF ${left.length}: `, `Still different from the PDF, ${left.length}: `) + left.slice(0, 4).map(name).join(' · ') + (left.length > 4 ? ' …' : ''));
    }
  }
  return { ...best, warnings: [...(best.warnings || []), ...notes] };
}
