// The graph tools an AI assistant has through MCP (js/mcp/tools.js): create
// a graph, look at it, look at the original image of a traced one (with its
// size in pixels, to point at it), calibrate the axes, add curves — points it
// read, or a curve followed by colour from a pixel it chose — and query
// values. The assistant can also look for the original data of a published
// graph first, and enter them as data, which beats any tracing.
//
// Every change goes through the graph's document: the person sees it happen
// in the workspace, and Ctrl+Z undoes it.

import { registerTool } from '../mcp/tools.js';
import { state } from '../core/state.js';
import { joinPath, dirOf, samePath } from '../core/paths.js';
import { newModel, parseInput, evaluate, writeGraphFile, newId } from './graph-model.js';
import { readDoc, writeDoc, isGraphDoc, imageOf } from './graph-doc.js';
import { graphStyle } from './graph-styles.js';
import { calibrationOf, axisCalibration, gridCalibration, calibrationResidual, colorMask, removeGrid, traceCurve, toDataPoints, traceUncertainty, pixelAt } from './graph-trace.js';
import { familyValue, seriesInverse, roots, withUncertainty } from './graph-math.js';
import { render } from './graph-render.js';

const text = (t) => [{ type: 'text', text: typeof t === 'string' ? t : JSON.stringify(t, null, 2) }];

async function absPath(p) {
  if (/^([a-zA-Z]:[\\/]|\/|\\\\)/.test(p)) return p;
  const cm = await import('../compile/compiler.js');
  const base = (await cm.activeRootDir()) || (state.documents[state.activeIndex]?.path ? dirOf(state.documents[state.activeIndex].path) : '');
  if (!base) throw new Error('Da una ruta absoluta (no hay proyecto abierto).');
  return joinPath(base, p);
}
/** The graph document at `path` (opened if needed), or the active one. */
async function graphDoc(path) {
  if (path) {
    const abs = await absPath(path);
    let d = state.documents.find((x) => x.path && samePath(x.path, abs));
    if (!d) { const ds = await import('../solid/stores/docStore.js'); await ds.openPath(abs); d = state.documents.find((x) => x.path && samePath(x.path, abs)); }
    if (!d) throw new Error(`No se pudo abrir ${abs}`);
    return d;
  }
  const d = state.documents[state.activeIndex];
  if (!isGraphDoc(d)) throw new Error('El documento activo no es un gráfico: indica «path» (un .tikz).');
  return d;
}
async function change(d, fn) {
  const { model, image } = readDoc(d);
  const m = JSON.parse(JSON.stringify(model));
  const img = await fn(m, image);
  await writeDoc(d, m, img === undefined ? image : img, { own: false });
  return m;
}
async function imageData(d, b64) {
  const bmp = await imageOf(d.id, b64);
  const c = document.createElement('canvas'); c.width = bmp.width; c.height = bmp.height;
  c.getContext('2d').drawImage(bmp, 0, 0);
  return c.getContext('2d').getImageData(0, 0, bmp.width, bmp.height);
}

registerTool({
  name: 'graph_create',
  title: 'Crear gráfico',
  description: 'Crea un gráfico nuevo (archivo .tikz con pgfplots, utilizable con \\input en cualquier editor LaTeX) y lo abre en Pyx. «lines» son entradas como en GeoGebra: "f(x) = 2x^2 - 3", "m = 2 [0, 5]", "A = (1, 2)", "datos = {(1,2), (2,3.5)}", "datos = Excel(\\"libro.xlsx\\", \\"Hoja1!A2:B20\\")", "Ajuste(datos, lineal)". Las funciones de una familia (ábaco) llevan su parámetro con «params».',
  inputSchema: {
    type: 'object',
    properties: {
      path: { type: 'string', description: 'Ruta del .tikz (relativa al proyecto), p. ej. graficos/perfil.tikz' },
      lines: { type: 'array', items: { type: 'string' } },
      params: { type: 'object', description: 'nombre del objeto → valor del parámetro de la familia, p. ej. {"h100": 100}' },
      family: { type: 'string', description: 'nombre del parámetro (p por defecto)' },
      axes: { type: 'object', description: '{xmin, xmax, ymin, ymax, xlabel, ylabel, xmode: "log"|"linear", ymode}' },
    },
    required: ['path'],
  },
  async run({ path, lines = [], params = {}, family, axes = {} }) {
    const abs = await absPath(path.endsWith('.tikz') ? path : `${path}.tikz`);
    const m = newModel();
    Object.assign(m.axes, axes);
    if (family) m.family.name = family;
    for (const l of lines) {
      const r = parseInput(l, m);
      if (r.kind === 'var') m.vars[r.name] = r.value; else m.objects.push(r.object);
    }
    for (const o of m.objects) if (o.name && params[o.name] != null) o.param = +params[o.name];
    const { writeTextFile } = await import('../core/platform.js');
    await writeTextFile(abs, writeGraphFile(m, null, await graphStyle(), { name: abs.split(/[\\/]/).pop().replace(/\.tikz$/, '') }));
    const ds = await import('../solid/stores/docStore.js');
    await ds.openPath(abs);
    return text(`Creado y abierto: ${abs}. En el documento: \\input{${path}} dentro de un figure (con \\usepackage{pgfplots}).`);
  },
});

registerTool({
  name: 'graph_read',
  title: 'Leer gráfico',
  description: 'El modelo de un gráfico: ejes, deslizadores, objetos (funciones, datos con su origen y número de puntos, parámetros de familia), calibración si es calcado.',
  inputSchema: { type: 'object', properties: { path: { type: 'string' } } },
  annotations: { readOnlyHint: true },
  async run({ path }) {
    const d = await graphDoc(path);
    const { model, image } = readDoc(d);
    const ev = evaluate(model);
    return text({
      axes: model.axes, vars: model.vars, family: model.family,
      objects: model.objects.map((o, i) => ({ ...o, points: o.points ? `${o.points.length} puntos` : undefined, error: ev.items[i] && ev.items[i].error })),
      traced: !!image, calibration: model.trace ? model.trace.calib : null, residualPx: model.trace ? model.trace.residual : null,
    });
  },
});

registerTool({
  name: 'graph_add',
  title: 'Añadir al gráfico',
  description: 'Añade entradas al gráfico, como en la barra de GeoGebra (funciones, deslizadores, puntos, datos, ajustes…). «set_axes» cambia los ejes.',
  inputSchema: { type: 'object', properties: { path: { type: 'string' }, lines: { type: 'array', items: { type: 'string' } }, set_axes: { type: 'object' } } },
  async run({ path, lines = [], set_axes: ax }) {
    const d = await graphDoc(path);
    const m = await change(d, (mm) => {
      if (ax) Object.assign(mm.axes, ax);
      for (const l of lines) { const r = parseInput(l, mm); if (r.kind === 'var') mm.vars[r.name] = r.value; else mm.objects.push(r.object); }
    });
    return text(`Hecho. Objetos: ${m.objects.map((o) => o.name || o.kind).join(', ')}`);
  },
});

registerTool({
  name: 'graph_view',
  title: 'Ver el gráfico',
  description: 'El gráfico como imagen (como lo dibuja Pyx en pantalla, con la imagen original debajo si es calcado), para comprobar cómo ha quedado.',
  inputSchema: { type: 'object', properties: { path: { type: 'string' }, with_original: { type: 'boolean' } } },
  annotations: { readOnlyHint: true },
  async run({ path, with_original: wo = true }) {
    const d = await graphDoc(path);
    const { model, image } = readDoc(d);
    const st = await graphStyle(model.style || 'base');
    const c = document.createElement('canvas'); c.width = 1200; c.height = 800;
    const ctx = c.getContext('2d'); ctx.scale(1.5, 1.5);
    const v = { xmin: +model.axes.xmin, xmax: +model.axes.xmax, ymin: +model.axes.ymin, ymax: +model.axes.ymax, xlog: model.axes.xmode === 'log', ylog: model.axes.ymode === 'log', w: 800, h: 533 };
    const extra = {};
    const cal = model.trace && calibrationOf(model.trace.calib);
    if (wo && image && cal) extra.image = { bitmap: await imageOf(d.id, image), cal, alpha: 0.5 };
    render(ctx, model, evaluate(model), v, st, extra);
    return [{ type: 'image', data: c.toDataURL('image/png').split(',')[1], mimeType: 'image/png' }];
  },
});

registerTool({
  name: 'graph_load_image',
  title: 'Cargar imagen para calcar',
  description: 'Pone la imagen (PNG/JPG, ruta en el disco) de un gráfico antiguo para calcarlo. Después: graph_original para verla y graph_calibrate.',
  inputSchema: { type: 'object', properties: { path: { type: 'string' }, image: { type: 'string', description: 'ruta de la imagen' } }, required: ['image'] },
  async run({ path, image: file }) {
    const d = await graphDoc(path);
    const { readBinaryFile } = await import('../core/platform.js');
    const bytes = new Uint8Array(await readBinaryFile(await absPath(file)));
    let s = ''; for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
    const b64 = btoa(s);
    await change(d, (m) => { m.trace = { calib: {}, curves: [] }; return b64; });
    const bmp = await imageOf(d.id, b64);
    return text(`Imagen cargada: ${bmp.width} × ${bmp.height} px.`);
  },
});

registerTool({
  name: 'graph_original',
  title: 'Ver la imagen original',
  description: 'La imagen original de un gráfico calcado, con su tamaño en píxeles: para localizar las marcas de los ejes (calibrar) y las curvas. Las coordenadas de píxel van desde la esquina superior izquierda.',
  inputSchema: { type: 'object', properties: { path: { type: 'string' } } },
  annotations: { readOnlyHint: true },
  async run({ path }) {
    const d = await graphDoc(path);
    const { image } = readDoc(d);
    if (!image) throw new Error('Este gráfico no tiene imagen original (graph_load_image).');
    const bmp = await imageOf(d.id, image);
    return [{ type: 'text', text: `Tamaño: ${bmp.width} × ${bmp.height} px (x hacia la derecha, y hacia abajo).` }, { type: 'image', data: image, mimeType: image.startsWith('/9j/') ? 'image/jpeg' : 'image/png' }];
  },
});

registerTool({
  name: 'graph_calibrate',
  title: 'Calibrar los ejes',
  description: 'Calibra la imagen original: dos marcas de cada eje con su posición en píxeles y su valor (X1, X2 en el eje x; Y1, Y2 en el eje y), lineales o logarítmicos; o, para una foto en perspectiva, «grid»: 4 o más cruces de rejilla {px, py, x, y}. Devuelve el residuo en píxeles.',
  inputSchema: {
    type: 'object',
    properties: {
      path: { type: 'string' },
      X1: { type: 'object', description: '{px, py, value}' }, X2: { type: 'object' }, Y1: { type: 'object' }, Y2: { type: 'object' },
      xlog: { type: 'boolean' }, ylog: { type: 'boolean' },
      grid: { type: 'array', items: { type: 'object' } },
    },
  },
  async run({ path, X1, X2, Y1, Y2, xlog = false, ylog = false, grid }) {
    const d = await graphDoc(path);
    const pt = (p) => p && { px: +p.px, py: +p.py, v: +(p.value ?? p.v) };
    let res = 0;
    await change(d, async (m, image) => {
      const calib = { X1: pt(X1), X2: pt(X2), Y1: pt(Y1), Y2: pt(Y2), xlog, ylog, grid: grid ? grid.map((g) => ({ px: +g.px, py: +g.py, x: +g.x, y: +g.y })) : undefined };
      const k = calib.grid && calib.grid.length >= 4 ? gridCalibration(calib.grid, calib) : axisCalibration(calib);
      res = calibrationResidual(k, calib);
      m.trace = { ...(m.trace || {}), calib, residual: +res.toFixed(3), curves: (m.trace && m.trace.curves) || [] };
      m.axes.xmode = xlog ? 'log' : 'linear'; m.axes.ymode = ylog ? 'log' : 'linear';
      if (image) {
        const bmp = await imageOf(d.id, image);
        const cs = [[0, 0], [bmp.width, 0], [0, bmp.height], [bmp.width, bmp.height]].map((q) => k.toData(q));
        m.axes.xmin = +Math.min(...cs.map((q) => q[0])).toPrecision(6); m.axes.xmax = +Math.max(...cs.map((q) => q[0])).toPrecision(6);
        m.axes.ymin = +Math.min(...cs.map((q) => q[1])).toPrecision(6); m.axes.ymax = +Math.max(...cs.map((q) => q[1])).toPrecision(6);
      }
      return image;
    });
    return text(`Calibrado. Residuo: ${res.toFixed(2)} px.`);
  },
});

registerTool({
  name: 'graph_add_curve',
  title: 'Añadir una curva',
  description: 'Añade una curva al gráfico: con «points» (datos [x, y] en unidades de los ejes: por ejemplo los datos originales encontrados en la publicación, que son siempre mejores que un calcado), con «points_px» (píxeles de la imagen original, se convierten con la calibración) o con «seed_px» [px, py]: un píxel sobre la curva, que Pyx sigue sola por su color (centro del trazo, con precisión de subpíxel). «param»: su valor en la familia de un ábaco.',
  inputSchema: {
    type: 'object',
    properties: {
      path: { type: 'string' }, name: { type: 'string' }, param: { type: 'number' },
      points: { type: 'array', items: { type: 'array', items: { type: 'number' } } },
      points_px: { type: 'array', items: { type: 'array', items: { type: 'number' } } },
      seed_px: { type: 'array', items: { type: 'number' } },
      tolerance: { type: 'number', description: 'tolerancia de color (15–160, 70 por defecto)' },
      source_note: { type: 'string', description: 'de dónde salen los datos (referencia), si no es un calcado' },
    },
  },
  async run({ path, name, param, points, points_px: ppx, seed_px: seed, tolerance = 70, source_note: note }) {
    const d = await graphDoc(path);
    let info = '';
    await change(d, async (m, image) => {
      const cal = m.trace && calibrationOf(m.trace.calib);
      let pts = points;
      let source = { type: note ? 'inline' : 'inline', note };
      let sigma;
      let gapsX;
      if (!pts && (ppx || seed)) {
        if (!cal) throw new Error('Calibra antes los ejes (graph_calibrate).');
        if (ppx) pts = ppx.map((p) => cal.toData(p));
        else {
          const im = await imageData(d, image);
          const rgb = pixelAt(im, seed[0], seed[1]);
          const mk = removeGrid(colorMask(im, rgb, tolerance), im.width, im.height);
          const tr = traceCurve(mk, im.width, im.height, seed[0], seed[1]);
          pts = toDataPoints(tr.points, cal);
          gapsX = tr.gaps.map(([a, b]) => [cal.toData([a, seed[1]])[0], cal.toData([b, seed[1]])[0]].sort((u, v) => u - v));
          info = `${pts.length} puntos seguidos por color${tr.gaps.length ? `, ${tr.gaps.length} hueco(s) sin tinta que no se rellenan` : ''}`;
          m.trace.curves = [...(m.trace.curves || []), { rgb, tol: tolerance }];
        }
        source = { type: 'trace' };
        const mid = pts[Math.floor(pts.length / 2)];
        if (mid) { const s = traceUncertainty(cal, mid, { residualPx: m.trace.residual || 0.5 }); sigma = { x: +s.x.toPrecision(3), y: +s.y.toPrecision(3) }; }
      }
      if (!pts || !pts.length) throw new Error('Da «points», «points_px» o «seed_px».');
      const id = newId();
      m.objects.push({ id, kind: 'data', name: name || `curva${m.objects.length + 1}`, points: pts.map(([x, y]) => [+(+x).toPrecision(8), +(+y).toPrecision(8)]), source, line: true, marks: source.type !== 'trace', interp: 'monotone', param: param ?? null, sigma, gaps: gapsX });
      if (m.trace && m.trace.curves && m.trace.curves.length && !m.trace.curves[m.trace.curves.length - 1].id && source.type === 'trace') m.trace.curves[m.trace.curves.length - 1].id = id;
      return image;
    });
    return text(`Curva añadida. ${info}`);
  },
});

registerTool({
  name: 'graph_query',
  title: 'Consultar el gráfico',
  description: 'Lee valores del gráfico: con x, la y de cada curva; con y, las x donde cada curva la alcanza; con x y p, la y de la familia (ábaco) para un parámetro aunque no esté dibujado (interpolando con toda la familia). Los valores de curvas calcadas llevan su ±.',
  inputSchema: { type: 'object', properties: { path: { type: 'string' }, x: { type: 'number' }, y: { type: 'number' }, p: { type: 'number' }, extrapolate: { type: 'boolean' } } },
  annotations: { readOnlyHint: true },
  async run({ path, x, y, p, extrapolate }) {
    const d = await graphDoc(path);
    const { model } = readDoc(d);
    const ev = evaluate(model);
    const logx = model.axes.xmode === 'log', logy = model.axes.ymode === 'log';
    const curves = ev.items.filter((it) => it.f && !it.error);
    const sig = (it) => (it.obj.sigma ? it.obj.sigma.y || 0 : 0);
    if (p != null && x != null) {
      const fam = curves.filter((it) => it.obj.param != null).map((it) => ({ p: +it.obj.param, f: it.f, it }));
      const r = familyValue(fam, x, p, { logy, logp: !!model.family?.log, extrapolate });
      if (r.y == null) return text(r.why);
      const u = Math.hypot(Math.max(0, ...fam.map((c) => sig(c.it))), r.spread || 0);
      return text({ x, p, y: r.y, uncertainty: u, shown: u ? withUncertainty(r.y, u) : String(r.y), extrapolated: !!r.extrapolated });
    }
    if (x != null) return text(curves.map((it) => ({ curve: it.obj.name || it.obj.kind, param: it.obj.param ?? undefined, y: it.f(x), uncertainty: sig(it) || undefined })));
    if (y != null) {
      return text(curves.map((it) => ({
        curve: it.obj.name || it.obj.kind,
        x: it.points ? seriesInverse(it.points, y, { logx, logy }) : roots((t) => it.f(t) - y, +model.axes.xmin, +model.axes.xmax),
      })));
    }
    throw new Error('Da x, y, o x y p.');
  },
});
