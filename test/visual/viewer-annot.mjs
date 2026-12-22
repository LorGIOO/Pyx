// Annotating the PDF in a real browser: dots and straight strokes, comments
// that stay on the page and follow their words, images at night.
// Run: npx vite (port 3042) in one terminal, then `node test/visual/viewer-annot.mjs`.
import { createRequire } from 'node:module';
const { chromium } = createRequire(import.meta.url)('playwright');
const A4 = [595, 842];
const b = await chromium.launch();
const p = await b.newPage({ viewport: { width: 1200, height: 940 } });
let bad = 0;
const check = (name, ok, got = '') => { if (!ok) bad++; console.log(ok ? 'bien' : 'MAL ', name, ok ? '' : JSON.stringify(got)); };
p.on('pageerror', (e) => check(`error en la página: ${e.message}`, false));
await p.goto('http://localhost:3042/test/visual/viewer-lab.html?ui');
await p.waitForFunction(() => window.labReady);
const load = async (shift) => { await p.evaluate(([s, d]) => window.lab.load(s, 'Informe', d), [[A4, A4], shift]); await p.waitForTimeout(900); };
await load(0);
await p.evaluate(() => { const { V, S } = window.lab; V.setZoom(1); S.setAnnotBarOpen(true); S.setAnnotTool('pen'); });
await p.waitForTimeout(500);
const [L, T] = await p.evaluate(() => { const r = document.querySelector('.pdf-page').getBoundingClientRect(); return [r.left, r.top]; });
const marks = () => p.evaluate(() => Object.values(window.lab.A.annotationData().marks).flat());
const m = p.mouse;

await m.click(L + 100, T + 200);
check('un clic es un punto', (await marks())[0]?.pts.length === 2, await marks());
await p.keyboard.down('Shift');
await m.move(L + 100, T + 300); await m.down();
for (let i = 1; i <= 20; i++) await m.move(L + 100 + i * 10, T + 300 + Math.sin(i) * 4);
await m.up(); await p.keyboard.up('Shift');
const line = (await marks())[1].pts;
check('Mayús: recta y horizontal', line.length === 4 && line[1] === line[3], line);

await p.evaluate(() => window.lab.S.setAnnotTool('note'));
const comment = async (x, y, text) => {
  await m.click(x, y); await p.waitForTimeout(80);
  await p.keyboard.type(text); await p.keyboard.press('Control+Enter'); await p.waitForTimeout(80);
};
for (const [x, y] of [[592, 400], [592, 838], [3, 838], [3, 3]]) await comment(L + x, T + y, 'Un comentario largo en el borde de la página, que ocupa varias líneas');
const outside = await p.evaluate(() => [...document.querySelectorAll('.annot-note-box')].filter((el) => {
  const a = el.getBoundingClientRect(), g = el.closest('.pdf-page').getBoundingClientRect();
  return a.left < g.left || a.top < g.top || a.right > g.right || a.bottom > g.bottom;
}).length);
check('los comentarios no se salen de la página', outside === 0 && (await marks()).length === 6, [outside, (await marks()).length]);

await m.move(L + 62, T + 74); await m.down(); await m.move(L + 140, T + 74, { steps: 6 }); await m.up();
await p.waitForTimeout(80); await p.keyboard.type('Sobre el texto'); await p.keyboard.press('Control+Enter');
const y0 = (await marks()).find((a) => a.txt)?.rects[0][1];
await load(200);
const y1 = (await marks()).find((a) => a.txt)?.rects[0][1];
check('el comentario sigue a sus palabras al recompilar', Math.abs(y1 - y0 - 200) < 3, [y0, y1]);

await p.evaluate(() => { window.lab.S.setAnnotTool(''); window.lab.S.setInvert(true); });
await p.waitForTimeout(900);
check('de noche, la imagen va aparte, sin filtro', await p.evaluate(() => {
  const c = document.querySelector('.pdf-page .pdf-images');
  return !!c && getComputedStyle(c).filter === 'none' && c.getContext('2d').getImageData(5, 5, 1, 1).data.join() === '255,255,255,255';
}));
await b.close();
process.exit(bad ? 1 : 0);
