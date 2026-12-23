// The windows of the tabs taken out of Pyx (VS Code's floating editors).
//
// Such a window runs no code of its own: it is an empty page of this same
// origin (public/detached.html) and the main window draws an editor pane in
// it (EditorPane.jsx, DetachedPanes). One program, one document, one kernel:
// there is nothing to keep in step between the two.
import { createSignal } from 'solid-js';
import { DelegatedEvents, delegateEvents } from 'solid-js/web';
import { destroyWindow, focusSelf, onCloseRequested, setWindowTitle } from '../../core/platform.js';

const OPEN_MS = 8000; // a window that has not loaded by then never will
const windows = new Map(); // pane id -> { win, body, setBody, stop }
/** The name of a pane's window for the system. */
export const paneLabel = (paneId) => `doc-${paneId}`;

/** Open the window of a pane, at `at` ({ x, y } on the screen) if given.
 *  `onClosed` runs when it goes away by itself (its X, a failure to open).
 *  Returns false when the system refuses it. */
export function openPaneWindow(paneId, at, onClosed) {
  const place = at ? `,left=${Math.round(at.x)},top=${Math.round(at.y)}` : '';
  const win = window.open(`/detached.html#${paneLabel(paneId)}`, paneLabel(paneId), `popup,width=900,height=720${place}`);
  if (!win) return false;
  // The page's <body>, once it is there to draw in.
  const [body, setBody] = createSignal(null);
  let unmirror = () => {};
  const lost = () => { if (windows.has(paneId)) onClosed(); };
  const onLoaded = (e) => {
    if (e.detail !== win) return;
    unmirror();
    unmirror = mirrorLook(win.document);
    prepare(win);
    win.addEventListener('pagehide', () => setTimeout(() => { if (win.closed) lost(); }, 100));
    setBody(win.document.body);
  };
  window.addEventListener('pyx:detached', onLoaded);
  const timer = setTimeout(() => { if (!body()) lost(); }, OPEN_MS);
  const unclose = onCloseRequested((e) => { e.preventDefault(); lost(); }, paneLabel(paneId));
  windows.set(paneId, {
    win,
    body,
    stop() {
      clearTimeout(timer);
      window.removeEventListener('pyx:detached', onLoaded);
      unmirror();
      unclose();
    },
  });
  return true;
}

/** Where a detached pane is drawn (null while its window loads). */
export const paneBody = (paneId) => windows.get(paneId)?.body() ?? null;

export function closePaneWindow(paneId) {
  const w = windows.get(paneId);
  if (!w) return;
  windows.delete(paneId);
  w.stop();
  destroyWindow(paneLabel(paneId)).catch(() => {});
  w.win.close();
}

/** Bring a pane's window to the front. */
export function raisePaneWindow(paneId) {
  windows.get(paneId)?.win.focus();
  focusSelf(paneLabel(paneId));
}

export function titlePaneWindow(paneId, title) {
  const w = windows.get(paneId);
  if (!w) return;
  w.win.document.title = title;
  setWindowTitle(title, paneLabel(paneId));
}

/** The detached pane whose window is under a point of the screen. */
export function paneAtScreen(x, y) {
  for (const [id, { win }] of windows) {
    if (x >= win.screenX && x <= win.screenX + win.outerWidth && y >= win.screenY && y <= win.screenY + win.outerHeight) return id;
  }
  return null;
}

/* ---------- making the empty page behave like the main window ---------- */

const setups = [];
/** `fn(win)` runs on every detached window (main.jsx: links, zoom, menu). */
export const onPaneWindow = (fn) => setups.push(fn);

function prepare(win) {
  // Solid listens for clicks and keys on the document, once per document.
  delegateEvents([...DelegatedEvents], win.document);
  for (const fn of setups) fn(win);
  // What the app listens for on ITS window — the shortcuts, a button let go —
  // happens here now: repeated there, and refused here when refused there.
  for (const type of ['keydown', 'keyup', 'mouseup']) {
    win.addEventListener(type, (e) => {
      const copy = new window[e.constructor.name](type, e);
      if (e.defaultPrevented) copy.preventDefault();
      if (!window.dispatchEvent(copy)) e.preventDefault();
    });
  }
}

/** The stylesheets and theme of the main window, kept the same in `doc`. */
function mirrorLook(doc) {
  const copies = new Map(); // the main window's node -> its copy
  const sync = () => {
    for (const [node, copy] of copies) if (!node.isConnected) { copy.remove(); copies.delete(node); }
    for (const node of document.head.querySelectorAll('link[rel="stylesheet"], style')) {
      const copy = copies.get(node);
      if (!copy) {
        copies.set(node, doc.importNode(node, true));
        doc.head.append(copies.get(node));
      } else if (copy.textContent !== node.textContent) copy.textContent = node.textContent;
    }
    const root = doc.documentElement;
    for (const name of root.getAttributeNames()) if (!document.documentElement.hasAttribute(name)) root.removeAttribute(name);
    for (const { name, value } of document.documentElement.attributes) root.setAttribute(name, value);
  };
  sync();
  const watch = new MutationObserver(sync);
  watch.observe(document.head, { childList: true, subtree: true, characterData: true });
  watch.observe(document.documentElement, { attributes: true });
  return () => watch.disconnect();
}
