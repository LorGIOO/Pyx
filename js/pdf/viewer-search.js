// Text search in the PDF (Ctrl+F when the viewer has the focus).
import { setSearchProgress } from '../solid/stores/previewStore.js';
import { V } from './viewer-state.js';
import { alive, goToPage } from './preview.js';
import { mounted, renderVisible, ensureLayers } from './viewer-render.js';

/* ---------- PDF text search (focus-aware Ctrl+F target) ----------
   Extracting a page's text means parsing it, so indexing a 7 000-page report is
   minutes of work. The old code did it in ONE synchronous-ish loop before
   returning any result: the app froze solid, with no progress and no way out.

   Now the index is built in chunks that yield to the event loop, it reports
   progress, it can be cancelled (a new search or a new document), and it is
   kept between searches. */
V.pageTexts = null;        // per-page plain text, cached per document

V.indexing = null;         // in-flight indexing promise

V.indexAbort = false;

V.findState = { query: '', flat: [], idx: -1 }; // flat = page number per match

export function cancelTextIndex() {
  V.indexAbort = true;
  V.indexing = null;
  V.pageTexts = null;
  setSearchProgress(0);
}

const nextFrame = () => new Promise((r) => setTimeout(r, 0));

async function ensurePageTexts() {
  if (V.pageTexts) return V.pageTexts;
  if (V.indexing) return V.indexing;
  if (!V.pdfDoc) return null;

  V.indexAbort = false;
  const doc = V.pdfDoc;
  const total = doc.numPages;
  V.indexing = (async () => {
    const texts = new Array(total);
    for (let n = 1; n <= total; n++) {
      if (V.indexAbort || doc !== V.pdfDoc) return null;
      let page, tc;
      try {
        page = await alive(doc, doc.getPage(n));
        tc = await alive(doc, page.getTextContent());
      } catch (_) {
        return null; // that PDF was replaced meanwhile
      }
      texts[n - 1] = tc.items.map((i) => i.str).join(' ');
      // Release the page's parsed data — holding 7 000 of them is hundreds of
      // MB. A page that is currently ON SCREEN is exempt: cleanup() drops the
      // operator list the in-flight render is reading from.
      if (!mounted.has(n - 1)) page.cleanup();
      // Yield every few pages so the UI keeps painting and stays interactive.
      if (n % 25 === 0) {
        setSearchProgress(n / total);
        await nextFrame();
      }
    }
    setSearchProgress(1);
    V.pageTexts = texts;
    V.indexing = null;
    return texts;
  })();
  return V.indexing;
}

function countIn(text, q) {
  let n = 0, i = 0;
  const t = text.toLowerCase(), k = q.toLowerCase();
  while ((i = t.indexOf(k, i)) >= 0) { n++; i += k.length; }
  return n;
}

/** Run a (case-insensitive) search over the whole PDF; returns total matches.
 *  Indexing happens off the UI thread's critical path (see ensurePageTexts). */
export async function pdfSearch(query) {
  V.findState = { query: query || '', flat: [], idx: -1 };
  clearFindHighlights();
  if (!query) { setSearchProgress(0); return 0; }
  const texts = await ensurePageTexts();
  if (!texts || V.findState.query !== query) return 0; // cancelled or superseded
  for (let p = 0; p < texts.length; p++) {
    const c = countIn(texts[p], query);
    for (let k = 0; k < c; k++) V.findState.flat.push(p + 1);
  }
  setSearchProgress(0);
  return V.findState.flat.length;
}

/** Jump to the next/previous match; highlights it in the page's text layer. */
export function pdfFindNext(dir = 1) {
  const f = V.findState;
  if (!f.flat.length) return { idx: -1, total: 0 };
  f.idx = (f.idx + dir + f.flat.length) % f.flat.length;
  const pageN = f.flat[f.idx];
  goToPage(pageN);
  // Highlight once the page has actually rendered its text layer.
  renderVisible().then(() => ensureLayers(pageN)).then(() => setTimeout(() => highlightMatches(pageN, f.query), 120));
  return { idx: f.idx, total: f.flat.length };
}

function clearFindHighlights() {
  if (!V.container) return;
  // Unwrap: flatten any text-layer span that holds match marks back to plain text.
  V.container.querySelectorAll('.pdf-textlayer span').forEach((s) => {
    if (s.querySelector('.pdf-find')) s.textContent = s.textContent;
  });
}

// Highlight ONLY the matched substring(s) inside each text span — not the whole
// line/sentence the span contains. The match is wrapped in an inline
// <span class="pdf-find"> that flows within the (scaleX-transformed) parent, so
// the highlight covers exactly the searched word.
function highlightMatches(pageN, query) {
  clearFindHighlights();
  const wrap = mounted.get(pageN - 1);
  if (!wrap || !query) return;
  const k = query.toLowerCase();
  let first = null;
  wrap.querySelectorAll('.pdf-textlayer span').forEach((s) => {
    const txt = s.textContent;
    const low = txt.toLowerCase();
    let i = low.indexOf(k);
    if (i < 0) return;
    const frag = document.createDocumentFragment();
    let pos = 0;
    while (i >= 0) {
      if (i > pos) frag.appendChild(document.createTextNode(txt.slice(pos, i)));
      const mark = document.createElement('span');
      mark.className = 'pdf-find';
      mark.textContent = txt.slice(i, i + k.length);
      frag.appendChild(mark);
      if (!first) first = mark;
      pos = i + k.length;
      i = low.indexOf(k, pos);
    }
    if (pos < txt.length) frag.appendChild(document.createTextNode(txt.slice(pos)));
    s.textContent = '';
    s.appendChild(frag);
  });
  if (first) {
    first.classList.add('pdf-find-current');
    first.scrollIntoView({ block: 'center', behavior: 'smooth' });
  }
}
