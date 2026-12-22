// The loupe (double-click) is a circle: nothing painted at the corners of its
// box, in day or night mode. Run: npx vite (port 3042), then
// `node test/visual/viewer-loupe.mjs [folder for the captures]`.
import { createRequire } from 'node:module';
const { chromium } = createRequire(import.meta.url)('playwright');
const out = process.argv[2];
const b = await chromium.launch();
const p = await b.newPage({ viewport: { width: 1000, height: 800 } });
await p.goto('http://localhost:3042/test/visual/viewer-lab.html');
await p.waitForFunction(() => window.labReady);
const R = 100, X = 400, Y = 400, W = 80; // the loupe is 200 px wide (LSIZE)
let bad = 0;
for (const night of [false, true]) {
  await p.evaluate(async (on) => (await import('/js/solid/stores/previewStore.js')).setInvert(on), night);
  await p.evaluate(() => window.lab.load([[595, 842]], 'lupa'));
  await p.waitForTimeout(800);
  // A line above and to the left of the circle: its shadow fades there, so
  // only a box shows as an EDGE between two neighbouring pixels.
  const strip = async () => {
    const png = await p.screenshot({ clip: { x: X - R - 60, y: Y - R - 10, width: W, height: 1 } });
    return p.evaluate(async ([b64, W]) => {
      const img = await createImageBitmap(await (await fetch(`data:image/png;base64,${b64}`)).blob());
      const c = new OffscreenCanvas(W, 1).getContext('2d');
      c.drawImage(img, 0, 0);
      return [...c.getImageData(0, 0, W, 1).data].filter((_, i) => i % 4 === 0);
    }, [png.toString('base64'), W]);
  };
  await p.mouse.move(X, Y);
  await p.mouse.down(); await p.mouse.up(); await p.mouse.down();
  await p.waitForTimeout(700);
  const px = await strip();
  if (out) await p.screenshot({ path: `${out}/lupa-${night ? 'noche' : 'dia'}.png` });
  const shown = await p.locator('.pdf-loupe').count();
  await p.mouse.up();
  const step = Math.max(...px.slice(1).map((v, i) => Math.abs(v - px[i])));
  const ok = shown > 0 && step < 12;
  if (!ok) bad++;
  console.log(ok ? 'bien' : 'MAL ', night ? 'noche' : 'día  ', 'lupa a la vista:', shown > 0, ' salto en la esquina:', step);
}
await b.close();
process.exit(bad ? 1 : 0);
