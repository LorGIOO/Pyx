# ---------------------------------------------------------------------------
# rich output: routing an object to its richest representation
# ---------------------------------------------------------------------------
def _safe_attr(obj, name):
    """A formatter method of `obj`, IPython-style: never on a class, never
    from a proxy object that claims to have every attribute."""
    if isinstance(obj, type):
        return None
    try:
        m = getattr(obj, name, None)
    except Exception:
        return None
    if not callable(m):
        return None
    try:
        if callable(getattr(obj, "_ipython_canary_method_should_not_exist_", None)):
            return None
    except Exception:
        return None
    return m


def _fig_number(obj):
    """The pyplot figure number of `obj`, or None if it isn't a figure.

    Duck-typed on purpose: matplotlib must not be imported to answer this, and
    a session that never plots must not pay for loading it. A pyplot-managed
    Figure is the only common object carrying both `savefig` and an integer
    `number`."""
    try:
        num = getattr(obj, "number", None)
    except Exception:
        return None
    if isinstance(num, bool) or not isinstance(num, int):
        return None
    return num if _safe_attr(obj, "savefig") is not None else None


_HANDLED = object()   # the object displayed itself (_ipython_display_)

_REPR_METHODS = (
    ("text/html", "_repr_html_"), ("text/markdown", "_repr_markdown_"),
    ("text/latex", "_repr_latex_"), ("image/svg+xml", "_repr_svg_"),
    ("image/png", "_repr_png_"), ("image/jpeg", "_repr_jpeg_"),
    ("image/gif", "_repr_gif_"), ("application/json", "_repr_json_"),
)
# JupyterLab's renderer ranks: html 50, markdown 60, latex 70, svg 80, images 90.
_MIME_ORDER = ("text/html", "text/markdown", "text/latex", "image/svg+xml",
               "image/png", "image/jpeg", "image/gif")


def _formatter():
    """IPython's DisplayFormatter, when this session has a real shell:
    sympy.init_printing and rich.pretty.install register their printers
    there, and Jupyter consults it for every output."""
    sh = _REAL
    if sh is None:
        return None
    try:
        return sh.display_formatter
    except Exception:
        return None


def _mime_bundle(obj, full=False):
    """{mime: data} with IPython's DisplayFormatter rules: _repr_mimebundle_
    first, then the _repr_*_ methods fill what is missing — but LAZILY, in
    JupyterLab's order, stopping at the first renderable one (unless `full`).
    IPython computes every format; after sympy.init_printing() that means an
    external LaTeX+dvipng run per value for a PNG nobody shows (30 s here).
    Only instances (never classes); a (data, metadata) tuple is unwrapped; a
    method that raises or returns None contributes nothing."""
    if isinstance(obj, type):
        return {}
    fmt = _formatter()
    data = {}
    mb = _safe_attr(obj, "_repr_mimebundle_")
    if mb is not None:
        try:
            b = mb(include=None, exclude=None)
            if isinstance(b, tuple):
                b = b[0]
            if isinstance(b, dict):
                data.update(b)
        except Exception:
            pass
    for mime, meth in _REPR_METHODS:
        if not full and any(m in data for m in _MIME_ORDER):
            break
        if mime in data:
            continue
        v = None
        try:
            if fmt is not None and mime in fmt.formatters:
                v = fmt.formatters[mime](obj)
            else:
                f = _safe_attr(obj, meth)
                v = f() if f is not None else None
        except Exception:
            v = None
        if isinstance(v, tuple):
            v = v[0]
        if v is not None and v != "" and v != b"":
            data[mime] = v
    return data


def _strip_math(s):
    """'$x$', '$$x$$', '\\[x\\]' -> 'x' for KaTeX display mode."""
    s = str(s).strip()
    for a, b in (("$$", "$$"), ("\\[", "\\]"), ("\\(", "\\)"), ("$", "$")):
        if s.startswith(a) and s.endswith(b) and len(s) > len(a) + len(b):
            inner = s[len(a):len(s) - len(b)]
            if "$" not in inner:
                return inner.strip()
    return s


def _vega_html(spec, mime):
    m = re.search(r"vegalite\.v(\d+)", mime)
    lite = ('<script src="https://cdn.jsdelivr.net/npm/vega-lite@%s"></script>' % m.group(1)) if m else ""
    div = "vg" + uuid.uuid4().hex[:10]
    return ('<div id="%s"></div><script src="https://cdn.jsdelivr.net/npm/vega@5"></script>%s'
            '<script src="https://cdn.jsdelivr.net/npm/vega-embed@6"></script>'
            '<script>vegaEmbed("#%s", %s);</script>') % (div, lite, div, json.dumps(spec))


def _display_from_bundle(data):
    """The Pyx display entry for a mime bundle (richest renderable wins)."""
    for mime in _MIME_ORDER:
        v = data.get(mime)
        if v is None:
            continue
        if mime == "text/html":
            return {"kind": "html", "data": str(v)}
        if mime == "text/markdown":
            return {"kind": "html", "data": _md_to_html(str(v))}
        if mime == "text/latex":
            # As Jupyter receives it, delimiters and all: the app tells a
            # formula from text with formulas in it (js/editor/math-split.js).
            return {"kind": "latex", "data": str(v)}
        if mime == "image/svg+xml":
            return {"kind": "svg", "data": v.decode("utf-8") if isinstance(v, bytes) else str(v)}
        b64 = base64.b64encode(v).decode("ascii") if isinstance(v, (bytes, bytearray)) else str(v)
        return {"kind": "image", "data": b64, "mime": mime}
    for mime, v in data.items():
        if mime.startswith(("application/vnd.vegalite.", "application/vnd.vega.")):
            return {"kind": "html", "data": _vega_html(v, mime)}
        if mime == "application/vnd.plotly.v1+json":
            pio = sys.modules.get("plotly.io")
            if pio is not None:
                try:
                    return {"kind": "html", "data": pio.to_html(
                        v, include_plotlyjs="cdn", full_html=False, validate=False)}
                except Exception:
                    pass
    if "application/json" in data:
        import html as _html
        return {"kind": "html", "data": "<pre>%s</pre>" % _html.escape(
            json.dumps(data["application/json"], indent=2, default=str))}
    return None


def _mime_route(obj):
    """Route an object to its richest representation, with Jupyter's rules.

    Returns a display entry, _HANDLED (the object displayed itself), or None
    (plain text)."""
    if isinstance(obj, type):
        return None
    ipd = _safe_attr(obj, "_ipython_display_")
    if ipd is not None:
        try:
            ipd()
            return _HANDLED
        except Exception:
            pass
    # A matplotlib figure — or an object that OWNS one and can save it
    # (seaborn's FacetGrid/PairGrid/JointGrid): show the figure once, and mark
    # it so the end-of-cell sweep does not show it a second time.
    fig = obj if _fig_number(obj) is not None else None
    if fig is None and _safe_attr(obj, "savefig") is not None:
        try:
            owner = getattr(obj, "figure", None)
        except Exception:
            owner = None
        fig = owner if _fig_number(owner) is not None else None
        if fig is None and hasattr(obj, "canvas"):
            fig = obj                      # Figure() not managed by pyplot
    if fig is not None:
        _EMITTED_FIGS.add(fig)
        png = _fig_png_or_why(fig)
        if png:
            return {"kind": "image", "data": png}
    # A numpy array is data, never a picture: a uint8 matrix used to be
    # shown as an image, hiding the numbers of a calculation (Jupyter shows
    # the array; plt.imshow or PIL show it as an image when that is meant).
    return _display_from_bundle(_mime_bundle(obj))


def _text_of(obj):
    """text/plain the way Jupyter shows it (IPython's pretty printer when this
    session has one, e.g. after sympy.init_printing), else repr(). A broken
    __repr__ must not fail the cell: IPython shows the error and moves on."""
    fmt = _formatter()
    if fmt is not None:
        try:
            t = fmt.formatters["text/plain"](obj)
            if isinstance(t, str):
                return t
        except Exception:
            pass
    try:
        t = repr(obj)
        return t if isinstance(t, str) else _safe_str(t)
    except BaseException as e:
        return "<%s object: repr() falló: %s: %s>" % (
            type(obj).__name__, type(e).__name__, _safe_str(e))


def _md_to_html(md):
    """Markdown → HTML via the `markdown` package, with a plain fallback."""
    try:
        import markdown as _md
        return _md.markdown(md, extensions=["tables", "fenced_code"])
    except Exception:
        import html as _html
        return "<pre style='white-space:pre-wrap'>%s</pre>" % _html.escape(md)


def _data_uri(source, mime):
    """Build a data: URI from a file path or raw bytes."""
    if isinstance(source, (bytes, bytearray)):
        data = bytes(source)
    else:
        with open(source, "rb") as f:
            data = f.read()
    return "data:%s;base64,%s" % (mime, base64.b64encode(data).decode("ascii"))


# ---------------------------------------------------------------------------
# display() — IPython.display's API, answered by this kernel
# ---------------------------------------------------------------------------
class _DisplayHandle:
    """IPython.display.DisplayHandle: display()/update() by display_id."""
    def __init__(self, display_id=None):
        self.display_id = display_id or uuid.uuid4().hex

    def display(self, obj, **kwargs):
        _display(obj, display_id=self.display_id, **kwargs)

    def update(self, obj, **kwargs):
        _display(obj, display_id=self.display_id, update=True, **kwargs)

    def __repr__(self):
        return "<DisplayHandle display_id=%s>" % self.display_id


def _mark(r):
    """Where in the cell's stdout this output was produced, so the app shows
    print('A'); display(x); print('B') as A, x, B — not A B, then x."""
    try:
        t = _STDOUT._target
        r["at"] = t.tell() if (t is not _BG_OUT and t is not _BG_ERR) else 0
    except Exception:
        pass
    return r


def _add_display(r, display_id=None, update=False):
    """Append a display entry; an update replaces the entry with that id (the
    cell's FINAL state is what Pyx sends, as Jupyter would show it)."""
    _mark(r)
    if display_id:
        r["display_id"] = display_id
        if update:
            for i, d in enumerate(DISPLAYS):
                if d.get("display_id") == display_id:
                    DISPLAYS[i] = r
            return
    DISPLAYS.append(r)


def _display(*objs, include=None, exclude=None, metadata=None, transient=None,
             display_id=None, raw=False, clear=False, update=False, **kwargs):
    """IPython.display.display, same signature and semantics."""
    if clear:
        _clear_output(wait=True)
    if transient and not display_id:
        display_id = transient.get("display_id")
    if display_id is True:
        display_id = uuid.uuid4().hex
    for obj in objs:
        if raw or include or exclude:
            if raw:
                data = dict(obj) if isinstance(obj, dict) else None
            else:
                data = dict(_mime_bundle(obj, full=True), **{"text/plain": _text_of(obj)})
            if data is None:
                r = {"text": _safe_str(obj)}
            else:
                if include:
                    data = {k: v for k, v in data.items() if k in include}
                if exclude:
                    data = {k: v for k, v in data.items() if k not in exclude}
                r = _display_from_bundle(data)
                if r is None and "text/plain" in data:
                    r = {"text": _safe_str(data["text/plain"])}
        else:
            r = _mime_route(obj)
            if r is None:
                r = {"text": _text_of(obj)}
        if r is None or r is _HANDLED:
            continue
        if "text" in r:
            if not display_id:
                print(r["text"])
                continue
            import html as _html
            r = {"kind": "html", "data": "<pre>%s</pre>" % _html.escape(r["text"])}
        _add_display(r, display_id, update)
    if display_id and not update:
        return _DisplayHandle(display_id)
    return None


def _update_display(obj, *, display_id, **kwargs):
    kwargs["update"] = True
    _display(obj, display_id=display_id, **kwargs)


def _clear_output(wait=False):
    """IPython.display.clear_output: drop what the cell has shown so far."""
    DISPLAYS.clear()
    for s in (_STDOUT, _STDERR):
        t = s._target
        if t is not _BG_OUT and t is not _BG_ERR:
            t.seek(0)
            t.truncate()


def _publish_display_data(data, metadata=None, source=None, *, transient=None,
                          update=False, **kwargs):
    """IPython.display.publish_display_data, answered by the kernel."""
    r = _display_from_bundle(data or {})
    if r is not None:
        _add_display(r, (transient or {}).get("display_id"), update)
    elif data and "text/plain" in data:
        print(data["text/plain"])


# ---------------------------------------------------------------------------
# The `pyx` module — the app's own helpers, imported like any other library
# ---------------------------------------------------------------------------
# NOTHING is injected into the user namespace. A cell starts as empty as a
# Jupyter cell does: numpy, matplotlib, handcalcs, pint and everything else must
# be imported by the document that uses them.
#
# What the kernel provides is the NOTEBOOK PROTOCOL, which belongs to the
# kernel and not to any library: `display()`, `get_ipython()`, routing an object
# to its richest representation, and capturing matplotlib figures. Every Jupyter
# kernel provides exactly these.
#
# Pyx's own helpers live in a real module:  from pyx import figure, tex


def _need(module_name, who):
    """Import a module on behalf of a `pyx` helper, with an error that names the
    missing library instead of a bare ImportError."""
    try:
        __import__(module_name)
        return sys.modules[module_name]
    except Exception:
        root = module_name.split(".")[0]
        raise ImportError(
            "%s necesita %s, que no esta instalado. Instalalo con "
            "`pip install %s` en la terminal integrada." % (who, root, root)
        )


def _build_pyx_module():
    """The `pyx` module: figure/table helpers for the LaTeX bridge, plus the
    display wrappers Jupyter keeps in `IPython.display`."""
    mod = types.ModuleType("pyx")
    mod.__doc__ = (
        "Ayudantes de Pyx para el puente LaTeX <-> Python.\n\n"
        "    from pyx import figure, figtex, tabletex, tex, texesc\n"
        "    from pyx import display, HTML, Markdown, Image, Audio, Video\n"
    )

    def figure(name, fig=None, dpi=150):
        """Save the current matplotlib figure into the project's single image
        folder and return its relative path:

            p = figure("g")  ->  \\includegraphics{\\py{p}}

        ALL Python-generated graphics live in ONE folder, ``xref``, next to the
        ROOT document — never one folder per file. The kernel's cwd is always
        the root document's directory (the app guarantees it, even when running
        a cell from an included chapter), so a bare relative path here lands in
        exactly one place, and the returned path compiles from any child file
        because the engine resolves the graphic against that same cwd."""
        plt = _need("matplotlib.pyplot", "figure()")
        figs_dir = os.path.join(os.getcwd(), "xref")
        os.makedirs(figs_dir, exist_ok=True)
        rel = "xref/" + str(name) + ".png"
        if fig is None and not plt.get_fignums() and _LAST_SHOWN[0] is not None:
            fig = _LAST_SHOWN[0]   # plt.show() already showed and closed it
        # Rendered in memory and written only if it CHANGED, in one atomic
        # rename: the image never exists half-written (the PDF, the explorer
        # and an open image tab saw it vanish while a cell re-ran), and an
        # unchanged figure keeps its date — nothing to recompile for it.
        import io as _io
        buf = _io.BytesIO()
        (fig or plt.gcf()).savefig(buf, format="png", dpi=dpi, bbox_inches="tight")
        data = buf.getvalue()
        target = os.path.join(figs_dir, str(name) + ".png")
        try:
            with open(target, "rb") as fh:
                if fh.read() == data:
                    return rel
        except OSError:
            pass
        tmp = target + ".pyx-tmp"
        with open(tmp, "wb") as fh:
            fh.write(data)
        try:
            os.replace(tmp, target)
        except OSError:
            # held open by another program (Windows): write in place instead
            with open(target, "wb") as fh:
                fh.write(data)
            try:
                os.remove(tmp)
            except OSError:
                pass
        return rel

    def figtex(name, caption=None, label=None, width=0.8, fig=None, dpi=150,
               placement="htbp"):
        """Save the current figure AND return the whole LaTeX float, ready to
        drop into the document with a single \\py{}."""
        rel = figure(name, fig=fig, dpi=dpi)
        parts = ["\\begin{figure}[%s]" % placement, "\\centering",
                 "\\includegraphics[width=%s\\linewidth]{%s}" % (width, rel)]
        if caption:
            parts.append("\\caption{%s}" % caption)
        if label:
            parts.append("\\label{%s}" % label)
        parts.append("\\end{figure}")
        return "\n".join(parts)

    def texesc(s):
        """Escape LaTeX special characters in plain text, so any Python string
        can be inserted with \\py{texesc(s)} without breaking the compile."""
        return _texesc_text(str(s))

    def tex(obj, prec=None, env="bmatrix", index=False):
        """Convert a Python object to LaTeX — the bridge for full formatting
        control from the document: \\py{tex(obj)}.

        sympy expr/matrix -> sympy.latex()            (math mode)
        pint Quantity     -> value + units in LaTeX   (math mode)
        numpy array       -> matrix environment `env` (math mode)
        pandas DataFrame  -> tabular (to_latex)       (text mode)
        float + prec      -> rounded                  (either)

        `prec` is always DECIMAL PLACES (0.1f), for a number, a table or a
        matrix alike: a table of MWh with prec=1 reads 41.2, not 4e+01.
        anything else     -> str(obj)

        Every branch is gated on the library being ALREADY imported by the
        document. Importing them here just to run an isinstance() check would
        pull sympy, pandas and numpy into a session that never asked for
        them — seconds of startup, and libraries the user cannot then swap."""
        sympy = sys.modules.get("sympy")
        if sympy is not None:
            try:
                if prec is not None and getattr(obj, "is_Float", False):
                    return _decimals(float(obj), prec)
                if isinstance(obj, (sympy.Basic, sympy.matrices.MatrixBase)):
                    return sympy.latex(obj)
            except Exception:
                pass
        pint = sys.modules.get("pint")
        if pint is not None:
            try:
                if isinstance(obj, pint.Quantity):
                    m = obj.magnitude
                    if isinstance(m, (int, float)):
                        num = _fmt(m) if prec is None else _decimals(m, prec)
                        units = "{:~L}".format(obj.units)
                        return "%s\\ %s" % (num, units) if units else num
                    if getattr(m, "ndim", 0):
                        return "%s\\ %s" % (tex(m, prec, env), "{:~L}".format(obj.units))
                    return "{:~L}".format(obj)
            except Exception:
                pass
        pd = sys.modules.get("pandas")
        if pd is not None:
            try:
                if isinstance(obj, pd.Series):
                    obj = obj.to_frame()
                if isinstance(obj, pd.DataFrame):
                    # pandas writes six decimals, and 0.000000 for what is not
                    # zero: a small number keeps its digits
                    ff = ((lambda v: _decimals(v, prec)) if prec is not None
                          else (lambda v: "%.6f" % v if v == 0 or abs(v) >= 1e-4 else _fmt(v)))
                    raw, obj = obj, _tidy_columns(obj)
                    each = getattr(obj, "map", None) or obj.applymap
                    obj = each(_plain_text).rename(columns=_plain_text, index=_plain_text)
                    obj = obj.rename_axis(index=_plain_text, columns=_plain_text)
                    try:
                        return obj.to_latex(index=index, float_format=ff)
                    except ImportError:  # a Python without jinja2
                        return _df_tabular(raw, index, lambda v: (
                            _plain_text(v) if isinstance(v, str) else ff(v) if isinstance(v, float) and v == v
                            else _df_cell(v)), _plain_text)
            except (AttributeError, TypeError, KeyError):
                pass
        np = sys.modules.get("numpy")
        if np is not None:
            try:
                if isinstance(obj, np.ndarray):
                    arr = np.atleast_2d(obj)
                    fmt = ((lambda v: _decimals(v, prec)) if prec is not None
                           else (lambda v: _fmt(v) if isinstance(v, np.floating) and np.isfinite(v) else str(v)))
                    rows = [" & ".join(fmt(v) for v in row) for row in arr]
                    return "\\begin{%s} %s \\end{%s}" % (env, " \\\\ ".join(rows), env)
            except Exception:
                pass
        if isinstance(obj, float) or np is not None and isinstance(obj, np.floating):
            return _decimals(obj, prec) if prec is not None else _fmt(obj)
        return str(obj)

    def tabletex(obj, caption=None, label=None, prec=None, index=False,
                 placement="htbp"):
        """A pandas DataFrame (or anything `tex` can typeset) as a complete,
        captioned LaTeX table."""
        body = tex(obj, prec=prec, index=index)
        parts = ["\\begin{table}[%s]" % placement, "\\centering"]
        if caption:
            parts.append("\\caption{%s}" % caption)
        if label:
            parts.append("\\label{%s}" % label)
        parts.append(body)
        parts.append("\\end{table}")
        return "\n".join(parts)

    class HTML:
        """Rich HTML output, like IPython.display.HTML."""
        def __init__(self, data):
            self.data = data
        def _repr_html_(self):
            return self.data
        def __repr__(self):
            return "<HTML>"

    class Markdown:
        """Markdown output."""
        def __init__(self, data):
            self.data = data
        def _repr_markdown_(self):
            return self.data
        def __repr__(self):
            return "<Markdown>"

    class Image:
        """Show an image file or raw bytes (png/jpg/gif)."""
        def __init__(self, source, mime=None):
            self.source = source
            if mime is None and isinstance(source, str):
                ext = os.path.splitext(source)[1].lower().lstrip(".")
                mime = {"jpg": "image/jpeg", "jpeg": "image/jpeg", "gif": "image/gif",
                        "svg": "image/svg+xml", "webp": "image/webp"}.get(ext, "image/png")
            self.mime = mime or "image/png"
        def _repr_html_(self):
            return '<img src="%s" style="max-width:100%%">' % _data_uri(self.source, self.mime)
        def __repr__(self):
            return "<Image>"

    class Audio:
        """Playable audio."""
        def __init__(self, source, mime=None):
            self.source = source
            if mime is None and isinstance(source, str):
                ext = os.path.splitext(source)[1].lower().lstrip(".")
                mime = {"mp3": "audio/mpeg", "ogg": "audio/ogg",
                        "m4a": "audio/mp4"}.get(ext, "audio/wav")
            self.mime = mime or "audio/wav"
        def _repr_html_(self):
            return '<audio controls src="%s"></audio>' % _data_uri(self.source, self.mime)
        def __repr__(self):
            return "<Audio>"

    class Video:
        """Playable video with controls/loop."""
        def __init__(self, source, mime=None, loop=False, autoplay=False):
            self.source = source
            if mime is None and isinstance(source, str):
                ext = os.path.splitext(source)[1].lower().lstrip(".")
                mime = {"webm": "video/webm", "ogv": "video/ogg",
                        "mov": "video/quicktime"}.get(ext, "video/mp4")
            self.mime = mime or "video/mp4"
            self.loop = loop
            self.autoplay = autoplay
        def _repr_html_(self):
            attrs = ("controls" + (" loop" if self.loop else "")
                     + (" autoplay muted" if self.autoplay else ""))
            return '<video %s style="max-width:100%%" src="%s"></video>' % (
                attrs, _data_uri(self.source, self.mime))
        def __repr__(self):
            return "<Video>"

    mod.figure = figure
    mod.figtex = figtex
    mod.tabletex = tabletex
    mod.tex = tex
    mod.texesc = texesc
    mod.display = _display
    mod.HTML = HTML
    mod.Markdown = Markdown
    mod.Image = Image
    mod.Audio = Audio
    mod.Video = Video
    mod.__all__ = ["figure", "figtex", "tabletex", "tex", "texesc", "display",
                   "HTML", "Markdown", "Image", "Audio", "Video"]
    return mod


# Names the kernel used to define for free. Kept ONLY so the resulting
# NameError can carry an instruction instead of being a dead end.
_MOVED_TO_PYX = {
    "figure", "figtex", "tabletex", "tex", "texesc",
    "HTML", "Markdown", "Image", "Audio", "Video",
}
_REMOVED_HINTS = {
    "hc": "importa handcalcs: from handcalcs.decorator import handcalc",
    "handcalc": "importalo: from handcalcs.decorator import handcalc",
    "ureg": "crealo tu: import pint; ureg = pint.UnitRegistry()",
}


def _name_hint(name):
    """Migration hint for a name this kernel used to define implicitly."""
    if name in _MOVED_TO_PYX:
        return ("ahora vive en el modulo pyx: escribe `from pyx import %s` "
                "al principio de la celda" % name)
    return _REMOVED_HINTS.get(name)


