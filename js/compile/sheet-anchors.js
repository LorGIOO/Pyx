// A \celda that follows its cell (sheets.rs `track`): when rows or columns
// are inserted or deleted in Excel, the address the document writes is
// rewritten to where the cell went — \celda{E44} → \celda{F44} — in every
// file of the project that places it: an open document through its editor
// (one step of Undo), a closed one on disk (.pltx through its container).
// The .tex keeps saying the truth, also outside Pyx.

/** Where the argument {…} of the command starting at `start` is: [from, to). */
export function argRange(text, start) {
  const m = /^\\[A-Za-z@]+\*?\s*(?:\[[^\]]*\]\s*)?\{/.exec(text.slice(start, start + 400));
  if (!m) return null;
  const from = start + m[0].length;
  const to = text.indexOf('}', from);
  return to < 0 ? null : [from, to];
}

/** `text` with each edit ({start, to}) put in place of its command's address.
 *  Returns null when an edit does not fit (the text moved on). */
export function applyAnchorEdits(text, edits) {
  const spans = [];
  for (const e of edits) {
    const r = argRange(text, e.start);
    if (!r) return null;
    spans.push({ from: r[0], to: r[1], insert: e.to });
  }
  spans.sort((a, b) => b.from - a.from);
  let out = text;
  for (const s of spans) out = out.slice(0, s.from) + s.insert + out.slice(s.to);
  return { text: out, changes: spans.slice().reverse() };
}

/**
 * Rewrite the moved addresses of one file. `io` gives what the compiler has:
 * { content, view (or null), isPltx, pltxRead, pltxWrite, readTextFile,
 *   writeTextFile }. Resolves to true when the file now says the new
 * addresses.
 */
export async function rewriteFile(path, edits, io) {
  const plan = applyAnchorEdits(io.content, edits);
  if (!plan) return false;
  if (io.view) {
    // the editor's text must still be the one the compile read
    if (io.view.state.doc.toString() !== io.content) return false;
    io.view.dispatch({ changes: plan.changes, userEvent: 'input.anchor' });
    return true;
  }
  try {
    if (io.isPltx) {
      const r = await io.pltxRead(path, false);
      if (!r || !r.is_zip || r.source !== io.content) return false;
      await io.pltxWrite(path, plan.text, r.outputs ?? null);
      return true;
    }
    if ((await io.readTextFile(path)) !== io.content) return false;
    await io.writeTextFile(path, plan.text);
    return true;
  } catch (_) {
    return false;
  }
}
