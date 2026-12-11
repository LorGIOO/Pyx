/* Images (\includegraphics) and the pieces cropped from the PDF. The bytes
 * are read before the conversion (index.js), so this part is synchronous. */
import { Converter, handle } from './convert.js';
import { pdfPagesSpec } from './tex-util.js';

const kv = (opt) => {
  const o = {};
  for (const part of String(opt || '').split(',')) {
    const m = /^\s*([A-Za-z]+)\s*(?:=\s*(.*?))?\s*$/.exec(part);
    if (m) o[m[1]] = m[2] === undefined ? true : m[2].replace(/^\{|\}$/g, '');
  }
  return o;
};

Object.assign(Converter.prototype, {
  addMedia(bytes, ext) {
    const n = this.media.length + 1;
    const m = { name: `image${n}.${ext}`, bytes, ext, rid: `rIdImg${n}` };
    this.media.push(m);
    return m;
  },

  image(file, opt) {
    const info = this.images && this.images.get(this.imageKey(file));
    if (!info || (!info.bytes && !info.crop)) {
      // not read yet (a name built by a macro): index.js reads it and converts again
      (this.missingImages ||= new Map()).set(this.imageKey(file), { file, from: this.file });
      if (this.finalPass) this.warn(`No se encontró la imagen «${file}».`);
      return;
    }
    if (!info.bytes && info.crop) { this.put(this.cropRun(info.crop)); return; }
    const o = kv(opt);
    let w = info.w, h = info.h;
    const ratio = h / w;
    const W = o.width ? this.len(o.width) : null;
    const H = o.height ? this.len(o.height) : o.totalheight ? this.len(o.totalheight) : null;
    if (W && H) {
      if (o.keepaspectratio) { const s = Math.min(W / w, H / h); w *= s; h *= s; } else { w = W; h = H; }
    } else if (W) { w = W; h = W * ratio; } else if (H) { h = H; w = H / ratio; } else if (o.scale) { w *= +o.scale; h *= +o.scale; }
    if (/^(90|-90|270)$/.test(String(o.angle || ''))) [w, h] = [h, w];
    const max = this.container.width || this.geom.textWidth;
    if (w > max * 1.02) { h *= max / w; w = max; }
    const m = this.addMedia(info.bytes, info.ext);
    const id = this.imgId++;
    this.put({ t: 'img', rid: m.rid, cx: w, cy: h, id, name: file.split('/').pop() });
  },

  imageKey(file) { return String(file).replace(/\\/g, '/').replace(/^\.\//, '').toLowerCase(); },

  /** The next piece of the PDF that stands for `kind` in this file (in order). */
  takeCrop(kind) {
    const key = `${this.file}\u0000${kind}`;
    const q = this.crops && this.crops.get(key);
    if (!q || !q.length) return null;
    // read in order, without using the queue up (the conversion may run twice)
    this.cropAt ||= {};
    const c = q[this.cropAt[key] = (this.cropAt[key] ?? -1) + 1];
    return c && c.bytes ? this.cropRun(c) : null;
  },
  cropRun(c) {
    const m = this.addMedia(c.bytes, 'png');
    return { t: 'img', rid: m.rid, cx: c.w, cy: c.h, id: this.imgId++, name: c.name || 'figura' };
  },
});

/** \includepdf (pdfpages): each page as a picture filling its own page. */
handle({
  includepdf(src) {
    const opts = src.readOpt();
    const file = src.readArg().trim();
    const pages = this.pdfPages && this.pdfPages.get(`${this.imageKey(file)}#${pdfPagesSpec(opts)}`);
    if (this.omitPdfs) return;
    if (!pages || !pages.length) { if (this.finalPass) this.warn(`No se pudo incluir «${file}».`); return; }
    const g = this.geom;
    for (const pg of pages) {
      this.endPar();
      const prev = this.container.blocks.filter((b) => b.t !== 'p' || b.runs.length).at(-1);
      const p = this.openPar('Normal');
      // a page of its own, unless the last thing was already a page end
      const ended = prev && prev.t === 'p' && prev.runs.at(-1)?.t === 'br' && prev.runs.at(-1).page;
      if (prev && !ended) p.pPr.pageBreakBefore = true;
      p.pPr.pageBreakBefore = p.pPr.pageBreakBefore || false;
      p.pPr.ind = { firstLine: 0 };
      // the page, scaled to the paper, behind the text, at the corner of the page
      const s = Math.min(g.w / pg.w, g.h / pg.h);
      const m = this.addMedia(pg.bytes, 'png');
      this.put({ t: 'img', rid: m.rid, cx: pg.w * s, cy: pg.h * s, x: (g.w - pg.w * s) / 2, y: (g.h - pg.h * s) / 2, page: true, id: this.imgId++, name: file.split('/').pop() });
      // and the page ends there, whatever follows
      this.put({ t: 'br', page: true });
      this.endPar();
    }
  },
});

export { kv };
