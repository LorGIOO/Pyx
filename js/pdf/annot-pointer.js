// What goes with the pointer while drawing on the PDF: a circle the size of
// the tip, and the measure of the stroke.
import { annotTool, annotWidth, getScale } from '../solid/stores/previewStore.js';

/** Tools whose pointer is a circle the size of their tip. */
const BRUSH_TOOLS = new Set(['pen', 'highlight', 'eraser', 'laser']);
/** Tools whose stroke can follow a ruler, and is measured. */
export const STROKE_TOOLS = new Set(['pen', 'highlight', 'line', 'arrow']);

/* ---------- the pointer: a circle the size of the tip ---------- */
let brush = null;
/** Diameter of the active tool's tip, in PDF points. */
export function tipSize(tool) {
  if (tool === 'highlight') return annotWidth() * 5;
  if (tool === 'eraser') return Math.max(5, annotWidth() * 4);
  if (tool === 'laser') return 0; // fixed on screen, see showBrush
  return annotWidth();
}
export function showBrush(e, k) {
  const tool = annotTool();
  if (!BRUSH_TOOLS.has(tool)) { hideBrush(); return; }
  if (!brush) {
    brush = document.createElement('div');
    brush.className = 'annot-brush';
    document.body.appendChild(brush);
  }
  // Never smaller than 4px: a 1pt pen at 60% zoom would be an invisible dot.
  const d = tool === 'laser' ? 10 : Math.max(4, tipSize(tool) * k);
  brush.classList.toggle('laser', tool === 'laser');
  brush.style.width = brush.style.height = `${d}px`;
  brush.style.transform = `translate(${e.clientX - d / 2}px, ${e.clientY - d / 2}px)`;
  brush.style.display = 'block';
}
export function hideBrush() { if (brush) brush.style.display = 'none'; }

/* ---------- what the stroke measures, beside the pointer ---------- */
let gauge = null;
let gaugeTimer = 0;
/** Show `text` by the pointer; '' takes it away, after `linger` ms. */
export function showGauge(e, text, linger = 0) {
  if (!text) {
    if (gauge && !gaugeTimer) gaugeTimer = setTimeout(() => { gaugeTimer = 0; gauge.remove(); }, linger);
    return;
  }
  clearTimeout(gaugeTimer);
  gaugeTimer = 0;
  if (!gauge) { gauge = document.createElement('div'); gauge.className = 'annot-gauge'; }
  if (!gauge.isConnected) document.body.appendChild(gauge);
  gauge.textContent = text;
  gauge.style.transform = `translate(${e.clientX + 16}px, ${e.clientY - 30}px)`;
}
/** Length of a freehand stroke, in screen px. */
export function strokePx(pts) {
  let d = 0;
  for (let i = 2; i + 1 < pts.length; i += 2) d += Math.hypot(pts[i] - pts[i - 2], pts[i + 1] - pts[i - 1]);
  return d * getScale();
}
// The circle must never outlive its reason: the tool is put down (the bar is
// closed with the pointer still over the page — the layer stops taking the
// pointer then, so it never hears it leave) or the pointer is elsewhere.
if (typeof window !== 'undefined') {
  window.addEventListener('pointermove', (e) => {
    if ((!brush || brush.style.display === 'none') && !(gauge && gauge.isConnected)) return;
    const over = e.target && e.target.closest && e.target.closest('.pdf-annotlayer');
    if (!over || !BRUSH_TOOLS.has(annotTool())) hideBrush();
    if (!over || !STROKE_TOOLS.has(annotTool())) showGauge(e, '');
  }, { capture: true, passive: true });
  window.addEventListener('blur', hideBrush);
}
