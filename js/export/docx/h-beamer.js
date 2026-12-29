/* Slides (beamer): each frame on its own page, its title as a heading, the
 * blocks as boxes. What appears step by step is all there at once. */
/** Overlay specifications (\item<2->, \only<1>…) out of a text; its lines stay. */
export const plainSlides = (s) => s.replace(/(\\(?:item|only|uncover|visible|invisible|onslide|alert|action|alt|temporal|includegraphics|text(?:bf|it|sl|rm|sf|color)|color|structure|frame(?:title|subtitle)?|note|pause|begin\s*\{[A-Za-z*]+\}))\s*<[^<>$\n]*>/g, '$1')
  .replace(/(\\(?:item|begin\s*\{(?:itemize|enumerate|description|frame)\}))\s*\[<[^<>\]\n]*>\]/g, '$1');

function slide(conv, body) {
  conv.endPar();
  if (conv.body.length) conv.pending.pageBreak = true;
  const inner = new conv.Src(body, conv.file);
  inner.readOpt();
  inner.readOpt();
  // \begin{frame}{Title}{Subtitle}
  for (const cs of ['frametitle', 'framesubtitle']) if (/^\s*\{/.test(inner.s.slice(inner.i))) conv.run(`\\${cs}{${inner.readArg()}}`);
  conv.run(inner.s.slice(inner.i));
  conv.endPar();
}

const commands = {
  frame(src) { src.readOpt(); slide(this, src.readArg()); },
  // (they only make the contents and the navigation bar)
  ...Object.fromEntries(['section', 'subsection', 'subsubsection', 'part'].map((n) => [n, function (src) { src.readStar(); src.readOpt(); src.readArg(); }])),
  frametitle(src) { src.readOpt(); const t = src.readArg(); if (t.trim()) this.heading(new this.Src(`{${t}}`, this.file), 'section', true); },
  framesubtitle(src) { src.readOpt(); const t = src.readArg(); this.endPar(); this.run(`\\noindent\\small ${t}\\par`); },
  titlepage() { this.makeTitle(); },
  institute(src) { src.readOpt(); this.docMeta.institute = src.readArg(); },
  titlegraphic(src) { src.readArg(); }, logo(src) { src.readArg(); },
  only(src) { this.run(src.readArg()); }, uncover(src) { this.run(src.readArg()); }, visible(src) { this.run(src.readArg()); },
  onslide(src) { if (src.nextIsGroup()) this.run(src.readArg()); }, action(src) { this.run(src.readArg()); }, invisible(src) { src.readArg(); },
  alt(src) { const a = src.readArg(); src.readArg(); this.run(a); },
  temporal(src) { src.readArg(); const a = src.readArg(); src.readArg(); this.run(a); },
  pause(src) { src.readOpt(); },
  alert(src) { this.run(src.readArg(), { color: 'FF0000' }); },
  structure(src) { this.run(src.readArg(), { color: this.colorOf('structure') || '3333B3' }); },
  column(src) { src.readOpt(); src.readArg(); },
  note(src) { src.readOpt(); src.readArg(); },
};

const block = (dflt) => function (src, name) {
  const title = src.readArg();
  const body = src.readEnv(name);
  // the colours the theme painted: read where the title and the text are
  const at = (t) => { const k = this.plain(t).trim(); return k && this.pdf ? this.pdf.styleAt(this.pdf.find(k, { move: false })) : null; };
  const look = at(title);
  this.colors.named.set('pyxblock', this.colors.rgb('white'));
  if (look && look.bg) this.colors.define('pyxblock', 'HTML', look.bg.replace('#', ''));
  const bar = look && look.bg;
  if (look && look.color) this.colors.define('pyxtitle', 'HTML', look.color.replace('#', ''));
  else this.colors.define('pyxtitle', 'HTML', bar ? 'FFFFFF' : dflt);
  const frame = bar ? 'pyxblock' : 'white';
  this.framed(body, `title={${title}},colframe=${frame},colback=${bar ? 'pyxblock!10!white' : 'white'},colbacktitle=${frame},coltitle=pyxtitle,left=4pt,right=4pt,top=2pt,bottom=2pt`, 'tcolorbox');
};

const envs = {
  frame(src) { slide(this, src.readEnv('frame')); },
  block: block('3333B3'), alertblock: block('FF0000'), exampleblock: block('007F00'),
  columns(src) { src.readOpt(); const body = src.readEnv('columns'); this.endPar(); this.run(body.replace(/\\column\s*(?:\[[^\]]*\])?\s*\{([^{}]*)\}((?:(?!\\column(?![a-z]))[\s\S])*)/g, '\\begin{column}{$1}$2\\end{column}')); this.endPar(); },
  column(src) { src.readOpt(); const w = this.len(src.readArg()); const body = src.readEnv('column'); this.miniBox(w, () => this.run(body), true); },
};

/** A converter that reads slides: these commands exist only there. */
export function slidesOn(conv) {
  conv.handlers = { __proto__: null, ...conv.handlers, ...commands };
  conv.envs = { __proto__: null, ...conv.envs, ...envs };
}
