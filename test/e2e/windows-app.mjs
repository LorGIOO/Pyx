// The installed app on a clean Windows, as someone who has just downloaded it:
// first start, «Preparar Pyx» (Python and Tectonic), and every example compiled
// with the LaTeX Pyx installs and with TeX Live. Driven through WebView2's
// debugging port. Run by .github/workflows/windows-app.yml.
import { spawn, execFileSync } from 'node:child_process';
import { cpSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { chromium } from 'playwright-core';

const INSTALLED = join(process.env.LOCALAPPDATA, 'Pyx');
const EXE = join(INSTALLED, 'pyx.exe');
const PORT = 9333;
// Only Windows' own folders in the PATH: no Python nor LaTeX of the machine.
const SYSTEM = 'C:\\Windows\\System32;C:\\Windows;C:\\Windows\\System32\\WindowsPowerShell\\v1.0';
const TEXLIVE = join('C:\\TinyTeX\\bin', readdirSync('C:\\TinyTeX\\bin')[0]);
// The app sets its own WebView2 arguments, so the environment variable is
// ignored: a policy adds the port. Of the machine (HKLM): the user's alone is not read.
execFileSync('reg', ['add', 'HKLM\\Software\\Policies\\Microsoft\\Edge\\WebView2\\AdditionalBrowserArguments',
  '/v', 'pyx.exe', '/t', 'REG_SZ', '/d', `--remote-debugging-port=${PORT}`, '/f']);

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let failed = 0, browser, page;
const check = (name, ok, extra = '') => { if (!ok) failed++; console.log(ok ? 'bien' : 'MAL ', name, extra); };

async function launch(args, path) {
  spawn(EXE, args, { env: { ...process.env, PATH: path, Path: path }, stdio: 'ignore', detached: true });
  for (let i = 0; !browser?.isConnected(); i++) {
    await sleep(500);
    try { browser = await chromium.connectOverCDP(`http://127.0.0.1:${PORT}`); } catch (e) { if (i > 60) throw e; }
  }
  while (!(page = browser.contexts()[0].pages()[0])) await sleep(250);
  page.on('pageerror', (e) => check('sin errores', false, e.stack));
  await page.waitForSelector('.status-bar');
  await sleep(4000);
}
async function quit(name) {
  await page.locator('.window-btn-close').first().click();
  const running = () => execFileSync('tasklist', ['/FI', 'IMAGENAME eq pyx.exe', '/NH']).toString().includes('pyx.exe');
  for (let i = 0; i < 40 && running(); i++) await sleep(250);
  check(`se cierra (${name})`, !running());
  await browser.close();
}
async function compile(name) {
  await page.keyboard.press('Control+Shift+b');
  let said = '';
  for (let i = 0; i < 400; i++) {
    await sleep(1000);
    said = (await page.locator('.status-bar').innerText()).replace(/\s+/g, ' ');
    if (/Compilado|Error de compilación|Sin PDF/.test(said) && !/…/.test(said)) break;
  }
  check(name, /Compilado ·/.test(said), said);
}

await launch([], SYSTEM);
for (const box of await page.locator('.setup-modal input[type=checkbox]').all()) if (!(await box.isChecked())) await box.click();
await page.locator('.setup-modal .setup-primary').click();
await page.waitForSelector('.setup-ok, .setup-error', { timeout: 900000 });
check('Preparar Pyx', await page.locator('.setup-ok').count(), (await page.locator('.setup-error').allInnerTexts()).join());
await quit('primer arranque');

const DIR = join(process.env.USERPROFILE, 'Documents', 'Proyecto ñ & 100% (raro) #1');
cpSync(join(INSTALLED, 'ejemplos'), DIR, { recursive: true });
const EXAMPLES = ['01-memoria-de-calculo/1. Main/_Preámbulo.pltx', '02-handcalcs-y-unidades/calculo-con-unidades.pltx',
  '03-cuaderno-de-jupyter/informe.pltx', '04-tablas-graficas-y-condicionales/estudio.pltx',
  '05-datos-de-excel/informe.pltx', '00-plantilla/1. Main/_Preámbulo.pltx'].map((f) => join(DIR, ...f.split('/')));
for (const [engine, path] of [['Tectonic', SYSTEM], ['TeX Live', `${SYSTEM};${TEXLIVE}`]]) {
  await launch([EXAMPLES[0]], path);
  for (const [i, file] of EXAMPLES.entries()) {
    if (i) { spawn(EXE, [file], { stdio: 'ignore', detached: true }); await sleep(3000); }
    await compile(`${engine}: ${file.slice(DIR.length + 1)}`);
  }
  await quit(engine);
}
process.exit(failed ? 1 : 0);
