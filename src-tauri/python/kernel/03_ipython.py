# ---------------------------------------------------------------------------
# magics: which ones THIS session has asked for
# ---------------------------------------------------------------------------
# `%%render` works because the document ran `import handcalcs.render` and that
# import registered the magic, exactly as in Jupyter — not because the kernel
# decided handcalcs is special. A library module stays in sys.modules across a
# reset, so its presence proves nothing: a document that DROPPED the import
# kept a working %%render until Pyx was restarted. So a magic is active only
# once registered, and after a reset only once the import statement of the
# module that registered it runs again.
_MAGIC_OWNERS = {}      # module -> magic names it registered (IPython's own excluded)
_MAGICS_ACTIVE = set()  # magic names usable in this session


def _note_magic(name, owner):
    owner = owner or ""
    if owner == "IPython" or owner.startswith("IPython."):
        return  # IPython's own magics are always there
    _MAGIC_OWNERS.setdefault(owner, set()).add(name)
    _MAGICS_ACTIVE.add(name)


def _note_magics_of(obj):
    """A Magics class/instance: note every line and cell magic it defines."""
    table = getattr(obj, "magics", None)
    owner = getattr(obj if isinstance(obj, type) else type(obj), "__module__", "")
    if isinstance(table, dict):
        for kind in ("line", "cell"):
            for name in (table.get(kind) or {}):
                _note_magic(name, owner)


def _activate_magics(name, fromlist):
    """`import X` / `from X import m` ran: X's magics are usable again."""
    names = _MAGIC_OWNERS.get(name)
    if names:
        _MAGICS_ACTIVE.update(names)
    # Version 2 registers its magic only if IPython is there; Pyx does not need it.
    if name.split(".")[0] == "handcalcs" and _handcalcs2():
        _MAGICS_ACTIVE.update(("render", "tex"))
    for f in fromlist or ():
        if isinstance(f, str):
            names = _MAGIC_OWNERS.get(name + "." + f)
            if names:
                _MAGICS_ACTIVE.update(names)


class _HandcalcsRender:
    """`import handcalcs.render`, which version 2 dropped (`import handcalcs`
    is enough there): the document keeps working with the version there is.
    Asked last, once Python has not found the module."""
    @staticmethod
    def find_spec(name, path=None, target=None):
        if name == "handcalcs.render" and _handcalcs2():
            from importlib.machinery import ModuleSpec
            return ModuleSpec(name, _HandcalcsRender)
        return None

    @staticmethod
    def create_module(spec):
        return None

    @staticmethod
    def exec_module(module):
        pass


sys.meta_path.append(_HandcalcsRender)


def _handcalcs2():
    """The document's handcalcs, when it is version 2 or later."""
    h = sys.modules.get("handcalcs")
    return h if hasattr(h, "HandCalcs") else None


def _magic_registered(name):
    return name in _MAGICS_ACTIVE


# ---------------------------------------------------------------------------
# get_ipython()
# ---------------------------------------------------------------------------
class _PyxEvents:
    """IPython's EventManager surface. matplotlib registers `post_execute`
    the first time pyplot resolves its backend in a session where IPython is
    loaded; without it EVERY plot of that session raised AttributeError."""
    def __init__(self):
        self.callbacks = {}

    def register(self, event, function):
        self.callbacks.setdefault(event, []).append(function)

    def unregister(self, event, function):
        try:
            self.callbacks.get(event, []).remove(function)
        except ValueError:
            pass

    def trigger(self, event, *args, **kwargs):
        for fn in list(self.callbacks.get(event, [])):
            try:
                fn(*args, **kwargs)
            except Exception:
                pass


class _PyxShell:
    """The `get_ipython()` of a session that has not loaded IPython.

    It exists so libraries that register cell magics at import time — handcalcs
    is the one that matters here — can be imported FOR REAL instead of being
    replaced by a stub, and so the probes libraries make (`.events`,
    `hasattr(ip, "kernel")`, `.config`) are answered without importing IPython.

    Anything else a library asks of it (display_formatter, run_line_magic,
    system, push...) upgrades the session to a REAL IPython InteractiveShell
    (see _real_shell) and is answered by it, instead of an AttributeError or
    — worse — a silent no-op."""
    colors = "NoColor"
    # pandas' is_terminal() and friends: a notebook kernel, not a terminal
    # (wide DataFrames get Jupyter's 20 columns, not an 80-character console).
    kernel = None

    def __init__(self):
        self.magics = {}
        self.user_ns = NS
        self.events = _PyxEvents()
        self.config = {}
        self._pending = []  # registrations to hand over to a real shell

    def enable_gui(self, gui=None):
        return None

    def register_magics(self, *objs):
        for o in objs:
            self.magics[getattr(o, "__name__", str(o))] = o
            _note_magics_of(o)
            self._pending.append(("class", o))
        if _REAL is not None:
            _REAL.register_magics(*objs)

    def register_magic_function(self, func, magic_kind="line", magic_name=None):
        name = magic_name or getattr(func, "__name__", "magic")
        self.magics[name] = func
        _note_magic(name, getattr(func, "__module__", ""))
        self._pending.append(("function", func, magic_kind, name))
        if _REAL is not None:
            _REAL.register_magic_function(func, magic_kind, magic_name)

    def run_cell_magic(self, magic_name, line, cell):
        if magic_name in ("render", "tex"):
            return _run_magic_cell(magic_name, line, cell)
        real = _real_shell()
        if real is not None:
            return real.run_cell_magic(magic_name, line, cell)
        fn = self.magics.get(magic_name)
        if callable(fn):
            return fn(line, cell)
        raise NotImplementedError(
            "la magia %%%%%s no esta disponible: IPython no esta instalado en "
            "este Python (pip install ipython)" % magic_name)

    def run_line_magic(self, magic_name, line, _stack_depth=1):
        real = _real_shell()
        if real is not None:
            return real.run_line_magic(magic_name, line, _stack_depth + 1)
        fn = self.magics.get(magic_name)
        if callable(fn):
            return fn(line)
        raise NotImplementedError(
            "la magia %%%s no esta disponible: IPython no esta instalado en "
            "este Python (pip install ipython)" % magic_name)

    def __getattr__(self, name):
        if name.startswith("__"):
            raise AttributeError(name)
        real = _real_shell() if ("IPython" not in sys.modules or _ipython_ready()) else None
        if real is None:
            raise AttributeError(
                "get_ipython().%s no esta disponible: IPython no esta instalado "
                "en este Python (pip install ipython)" % name)
        return getattr(real, name)

    def __repr__(self):
        return "<PyxShell>"


_SHELL = _PyxShell()
_REAL = None           # the real IPython shell, created on demand
_REAL_EVENTS0 = None   # its event callbacks right after creation (for reset)


def _real_shell(create=True):
    """A real IPython InteractiveShell bound to the kernel namespace.

    Created lazily — importing IPython costs ~0.9 s — the first time a cell
    uses IPython syntax (%magic, !cmd, obj?), the document imports IPython
    (e.g. `from IPython.display import display`, or handcalcs), or a library
    asks get_ipython() for something the minimal shell lacks. Pyx still
    executes the cells itself; the shell provides what IPython provides:
    magics, `!` escapes, display_formatter, events, config..."""
    global _SHELL_BUILDING
    if _REAL is not None or not create or _SHELL_BUILDING:
        # Re-entrancy: building the shell imports IPython modules, which run
        # the import hook, which may ask for the shell again. A second build
        # nested inside the first raised MultipleInstanceError, and the first
        # %magic of a session (`%matplotlib inline`) failed as a SyntaxError.
        return _REAL
    _SHELL_BUILDING = True
    try:
        return _build_real_shell()
    finally:
        _SHELL_BUILDING = False


_SHELL_BUILDING = False
_SHELL_CLASS = None   # PyxInteractiveShell, defined once


def _shell_class():
    global _SHELL_CLASS
    if _SHELL_CLASS is not None:
        return _SHELL_CLASS
    from IPython.core.interactiveshell import InteractiveShell
    from IPython.core.displaypub import DisplayPublisher
    from IPython.core.displayhook import DisplayHook
    from traitlets import Type

    class _Pub(DisplayPublisher):
        def publish(self, data, metadata=None, source=None, *, transient=None,
                    update=False, **_kw):
            _publish_display_data(data, metadata, source, transient=transient, update=update)

        def clear_output(self, wait=False):
            _clear_output(wait)

    class _Hook(DisplayHook):
        # Pyx renders a cell's result itself.
        def write_output_prompt(self):
            pass

        def write_format_data(self, format_dict, md_dict=None):
            pass

    class PyxInteractiveShell(InteractiveShell):
        display_pub_class = Type(_Pub)
        displayhook_class = Type(_Hook)
        kernel = None  # see _PyxShell.kernel

        def init_sys_modules(self):
            pass  # the kernel owns sys.modules["__main__"] (_USER_MAIN)

        def init_virtualenv(self):
            pass  # no "Attempting to work in a virtualenv" warnings

        def enable_matplotlib(self, gui=None):
            # `%matplotlib inline`: Pyx always captures figures inline.
            return ("inline", "agg")

        def enable_gui(self, gui=None):
            pass

        def register_magic_function(self, func, magic_kind="line", magic_name=None):
            super().register_magic_function(func, magic_kind, magic_name)
            _note_magic(magic_name or func.__name__, getattr(func, "__module__", ""))

        def register_magics(self, *objs):
            super().register_magics(*objs)
            for o in objs:
                _note_magics_of(o)

        def run_cell_magic(self, magic_name, line, cell):
            if magic_name in ("render", "tex"):
                return _run_magic_cell(magic_name, line, cell)
            return super().run_cell_magic(magic_name, line, cell)

    _SHELL_CLASS = PyxInteractiveShell
    return _SHELL_CLASS


def _build_real_shell():
    global _REAL, _REAL_EVENTS0
    try:
        from traitlets.config import Config
        cls = _shell_class()
        cfg = Config()
        cfg.HistoryManager.enabled = False  # never touch ~/.ipython history.sqlite
        cfg.InteractiveShell.cache_size = 0  # Out/_ are kept by the kernel; no gc per reset
        cfg.InteractiveShell.colors = "NoColor"
        # IPython's start-up resets _, __, ___, In and Out: keep the session's.
        keep = {k: NS[k] for k in ("_", "__", "___", "In", "Out") if k in NS}
        if cls.initialized():
            sh = cls.instance()
        else:
            sh = cls.instance(config=cfg, user_module=_USER_MAIN, user_ns=NS)
    except Exception:
        return None
    for k in ("_", "__", "___"):
        if k in keep:
            NS[k] = keep[k]
    if isinstance(keep.get("In"), list) and isinstance(NS.get("In"), list) and NS["In"] is not keep["In"]:
        NS["In"][:] = keep["In"]
    if isinstance(keep.get("Out"), dict) and isinstance(NS.get("Out"), dict) and NS["Out"] is not keep["Out"]:
        NS["Out"].update(keep["Out"])
    _UNDERS[:] = [NS.get("_", ""), NS.get("__", ""), NS.get("___", "")]
    # Registrations made on the minimal shell before the upgrade (handcalcs).
    for item in list(_SHELL._pending):
        try:
            if item[0] == "class":
                sh.register_magics(item[1])
            else:
                _k, func, kind, name = item
                sh.register_magic_function(func, kind, name)
        except Exception:
            pass
    # Event callbacks registered on the minimal shell (matplotlib).
    for ev, cbs in list(_SHELL.events.callbacks.items()):
        for cb in cbs:
            try:
                sh.events.register(ev, cb)
            except Exception:
                pass
    _SHELL.events.callbacks.clear()
    _REAL = sh
    _REAL_EVENTS0 = {k: list(v) for k, v in sh.events.callbacks.items()}
    # InteractiveShell puts IPython's display() in builtins; the kernel's wins.
    _install_kernel_builtins()
    if _PROC0 is not None:
        import builtins
        _PROC0["builtins"]["__IPYTHON__"] = builtins.__dict__.get("__IPYTHON__", True)
    _patch_ipython_shell()
    return sh


def _ipython_ready():
    """IPython is loaded AND no part of it is still initialising: creating
    the shell from inside IPython's own import is a circular import."""
    for name in ("IPython", "IPython.core.interactiveshell"):
        m = sys.modules.get(name)
        if m is None or getattr(getattr(m, "__spec__", None), "_initializing", False):
            return False
    return True


def _pyx_get_ipython():
    """What get_ipython() returns: the real shell once IPython is loaded
    (cheap then: ~10 ms), the minimal one otherwise."""
    if _REAL is not None:
        return _REAL
    if _ipython_ready():
        return _real_shell() or _SHELL
    return _SHELL


def _trigger(event, *args):
    """IPython events (pre/post_run_cell…): autoreload, libraries' hooks."""
    try:
        if _REAL is not None:
            _REAL.events.trigger(event, *args)
        else:
            _SHELL.events.trigger(event, *args)
    except Exception:
        pass


def _exec_info(code):
    if _REAL is None:
        return None
    try:
        from IPython.core.interactiveshell import ExecutionInfo
        return ExecutionInfo(code, True, False, True, None)
    except Exception:
        return None


def _exec_result(info, exc):
    if _REAL is None:
        return None
    try:
        from IPython.core.interactiveshell import ExecutionResult
        r = ExecutionResult(info)
        r.error_in_exec = exc
        return r
    except Exception:
        return None


def _patch_ipython_shell():
    """Make IPython's own module-level API talk to THIS kernel.

    `from IPython.display import display` (the most common line in any
    notebook) bound IPython's display(), which without an InteractiveShell
    just PRINTS "<IPython.core.display.HTML object>". Same for clear_output,
    update_display, publish_display_data — and get_ipython(), which returns
    None without a shell: handcalcs then failed at import with
    ``'NoneType' object has no attribute 'register_magic_function'``.

    Runs on every IPython import (idempotent), because IPython.display and
    friends load lazily and `from X import name` binds the value, not the
    module. Reads from sys.modules; never imports IPython."""
    if sys.modules.get("IPython") is None:
        return
    repl = {"get_ipython": _pyx_get_ipython, "display": _display,
            "clear_output": _clear_output, "update_display": _update_display,
            "publish_display_data": _publish_display_data}
    for name, mod in list(sys.modules.items()):
        if mod is None or not (name == "IPython" or name.startswith("IPython.")):
            continue
        d = getattr(mod, "__dict__", None)
        if not isinstance(d, dict):
            continue
        for attr, fn in repl.items():
            cur = d.get(attr)
            if cur is not None and cur is not fn:
                try:
                    setattr(mod, attr, fn)
                except Exception:
                    pass


def _install_kernel_builtins():
    """What the KERNEL provides, as opposed to what a LIBRARY provides:
    `display()` and `get_ipython()`. They live in builtins, so a namespace reset
    does not have to put them back and `dir()` in a cell lists only the
    document's own names. Re-asserted before every cell: a library that
    instantiated IPython's shell rebinds builtins.display."""
    import builtins
    if builtins.__dict__.get("display") is not _display:
        builtins.display = _display
    if builtins.__dict__.get("get_ipython") is not _pyx_get_ipython:
        builtins.get_ipython = _pyx_get_ipython
    if "pyx" not in sys.modules:
        sys.modules["pyx"] = _build_pyx_module()


# ---------------------------------------------------------------------------
# handcalcs cell magics (%%render / %%tex)
# ---------------------------------------------------------------------------
def _parse_line_args(line):
    """Validate the arguments on a %%render / %%tex magic line.

    handcalcs' own parser is used whenever the library is loaded — and it
    always is by the time a magic runs, since `import handcalcs.render` is what
    registers the magic. That way a handcalcs release that adds or changes an
    argument is honoured as Jupyter would honour it, instead of meeting a copy
    of the parser frozen at the version this kernel was written against. The
    copy below is only the fallback."""
    real = getattr(sys.modules.get("handcalcs.render"), "parse_line_args", None)
    if callable(real):
        try:
            return real(line or "")
        except Exception:
            pass
    valid_args = ["params", "long", "short", "sympy", "symbolic", "_testing"]
    sympy_arg = ["sympy"]
    parsed = {"override": "", "precision": None, "sympy": False, "sci_not": None}
    precision = ""
    for arg in (line or "").split():
        low = arg.lower()
        if low in sympy_arg:
            parsed["sympy"] = True
            continue
        if low == "sci_not":
            parsed["sci_not"] = True
        for valid in valid_args:
            if low in valid:
                parsed["override"] = valid
                break
        try:
            precision = int(arg)
        except ValueError:
            pass
        if precision or precision == 0:
            parsed["precision"] = precision
    return parsed


class MagicNotRegistered(Exception):
    """A cell magic was used that no library has registered in this session."""


# A whole word, as IPython requires: %%renderx / %%texture are not it.
_MAGIC_LINE = re.compile(r"%%(render|tex)(?:[ \t]+(.*))?$")
# Could this cell contain IPython-only syntax? (%magic, !cmd, x = !cmd, obj?)
_IPY_SYNTAX = re.compile(r"(?m)^\s*(%|!)|=\s*!|\?\s*$")


def _plain_prefix(lines):
    """True when the lines before a magic line are code on their own — so the
    magic is not, say, the inside of a triple-quoted string."""
    src = "\n".join(lines)
    try:
        compile(src, "<magic-check>", "exec", ast.PyCF_ONLY_AST | _FLAGS)
        return True
    except SyntaxError:
        # IPython lines before the magic (`%matplotlib inline`) are not a string
        return bool(_IPY_SYNTAX.search(src)) and src.count('"""') % 2 == 0 \
            and src.count("'''") % 2 == 0
    except Exception:
        return False


def _detect_magic(code):
    """If the cell uses a handcalcs cell magic, split it into the parts we need.

    Returns ``{"setup", "calc", "args", "kind", "magic_idx", "full"}`` or
    ``None``. ``setup`` is everything before the magic line (imports,
    assignments) — run but not rendered; ``calc`` is everything after — run
    and rendered by handcalcs."""
    lines = code.split("\n")
    for i, ln in enumerate(lines):
        m = _MAGIC_LINE.match(ln.strip())
        if not m:
            continue
        if i and not _plain_prefix(lines[:i]):
            continue
        return {
            "setup": "\n".join(lines[:i]),
            "calc": "\n".join(lines[i + 1:]),
            "args": (m.group(2) or "").strip(),
            "kind": m.group(1),
            "magic_idx": i,  # 0-based line of the magic within the cell
            "full": code,    # the whole cell, for traceback line mapping
        }
    return None


def _render_handcalcs(magic):
    """Execute a %%render/%%tex cell and return its handcalcs LaTeX.

    Variables persist in NS (so later cells and \\py{...} can use them). Import
    lines are executed but not typeset (handcalcs renders assignments).

    The cell registers under a `<calc-cell-N>` filename with PADDED line
    numbers, so a traceback inside a handcalcs cell maps to the exact editor
    line (clickable) just like a normal cell — setup lines start at line 1 and
    the calc part starts right after the %%render/%%tex line."""
    global _cell_seq, _last_cell_file

    _cell_seq += 1
    filename = "<calc-cell-%d>" % _cell_seq
    _last_cell_file = filename
    full = magic.get("full", "")
    _register_cell_source(filename, full)

    # The setup runs FIRST, so a cell that imports handcalcs on its own first
    # line and then uses the magic works — the check below has to see the
    # imports this very cell performs.
    setup = magic["setup"]
    if setup.strip():
        tree = compile(setup, filename, "exec", ast.PyCF_ONLY_AST | _FLAGS)
        _scan_for_patches(tree)
        _exec_code(compile(tree, filename, "exec", _FLAGS))

    kind = magic.get("kind", "render")
    if not _magic_registered(kind):
        raise MagicNotRegistered(
            "la celda usa %%" + kind + " pero ninguna libreria ha registrado esa "
            "magia en esta sesion. Anade `import handcalcs.render` (igual que en "
            "Jupyter) en una celda anterior o al principio de esta."
        )
    if _handcalcs2():
        return _render_handcalcs2(magic, filename)
    _hand = sys.modules.get("handcalcs.handcalcs")
    if _hand is None:
        import handcalcs.handcalcs as _hand  # part of the library already loaded

    args = _parse_line_args(magic["args"])
    # IPython removes a uniform leading indent before running the body.
    calc = textwrap.dedent(magic["calc"])
    if args.get("sympy"):
        # As in Jupyter: a line handcalcs cannot convert is an error, not a
        # silent fall-back to the unconverted cell.
        from handcalcs import sympy_kit as _skit
        calc = _skit.convert_sympy_cell_to_py_cell(calc, NS)

    if calc.strip():
        # Pad so exec line numbers equal FULL-cell line numbers (magic line is
        # cell line magic_idx+1, 1-based; calc starts at magic_idx+2).
        pad = "\n" * (magic.get("magic_idx", 0) + 1)
        tree = compile(pad + calc, filename, "exec", ast.PyCF_ONLY_AST | _FLAGS)
        _scan_for_patches(tree)
        _exec_code(compile(tree, filename, "exec", _FLAGS))

    # Render source: drop import lines (handcalcs renders assignments/comments).
    # NOT stripped: handcalcs reads the cell type (# Parameters / # long /
    # # short / # symbolic) from the FIRST line, and in Jupyter a blank first
    # line means "no cell type".
    render_src = "\n".join(
        ln for ln in calc.split("\n")
        if not ln.strip().startswith(("import ", "from "))
    )
    if not render_src.strip():
        return None
    try:
        return _hand.LatexRenderer(render_src, NS, args).render()
    except Exception as exc:
        # The code ran; handcalcs could not TYPESET it. Point at the first
        # line it cannot typeset on its own, so the error is clickable.
        first = magic.get("magic_idx", 0) + 2
        for i, ln in enumerate(calc.split("\n")):
            s = ln.strip()
            if not s or s.startswith(("#", "import ", "from ")):
                continue
            try:
                _hand.LatexRenderer(ln, NS, args).render()
            except Exception:
                exc._pyx_line = first + i
                break
        raise


def _render_handcalcs2(magic, filename):
    """The same with handcalcs 2, through its own renderer: only what goes
    around a formula changes (`\\[…\\]`, as version 1 writes it: what the
    editor, the PDF and Word already show), and no `\\resizebox` box."""
    from handcalcs.parsing import line_values, sympy_substitution
    from handcalcs.renderers.latex import LatexRenderer

    if "=" in magic["args"]:
        raise ValueError("Pyx no admite argumentos con «=» en %%render: "
                         "escribe los valores en la celda")

    class Renderer(LatexRenderer):
        name = None  # not one more for the document to choose
        MATH_OPEN = "\\[\n\\begin{aligned}"
        MATH_CLOSE = "\\end{aligned}\n\\]"
        MATH_SKIP = FIT_DEFINITION = ""

        def math_group(self, rows):
            return "%s\n%s\n%s" % (self.MATH_OPEN, self.ROW_SEP.join(rows), self.MATH_CLOSE)

        def paragraph(self, text):
            return text if text.startswith("\\[") else super().paragraph(text)

    # Padded so that its line numbers are the cell's.
    src = "\n" * (magic.get("magic_idx", 0) + 1) + textwrap.dedent(magic["calc"])
    if not src.strip():
        return None
    codes = set()

    def run(chunk):
        tree = compile(chunk, filename, "exec", ast.PyCF_ONLY_AST | _FLAGS)
        _scan_for_patches(tree)
        co = compile(tree, filename, "exec", _FLAGS)
        codes.add(co)
        _exec_code(co)
        return True

    # What each line was worth when it ran (`x = x + 1` shows both).
    values = line_values.LineValues(src)
    with line_values.recording(values, lambda frame: frame.f_code in codes):
        if sympy_substitution.has_sympy_commands(src):
            src = sympy_substitution.run_staged(
                src, NS, run, lambda s: values.add_names(s.line, s.names))
        else:
            run(src)
    # Imports run, but are not part of the calculation.
    body = "\n".join("" if ln.strip().startswith(("import ", "from ")) else ln for ln in src.split("\n"))
    return _handcalcs2().HandCalcs(Renderer()).render_run(body, NS, values).strip() or None


def _run_magic_cell(kind, line, cell):
    """get_ipython().run_cell_magic('render', '', '...') — what `jupyter
    nbconvert --to script` writes for every %%render cell: run it for real."""
    global _last_cell_file
    if not _magic_registered(kind):
        raise MagicNotRegistered(
            "la magia %%" + kind + " no esta registrada en esta sesion: anade "
            "`import handcalcs.render` antes de usarla.")
    outer = _last_cell_file  # keep the calling cell's error mapping
    try:
        latex = _render_handcalcs({"setup": "", "calc": cell, "args": line or "",
                                   "kind": kind, "magic_idx": -1, "full": cell})
    finally:
        _last_cell_file = outer
    if latex:
        DISPLAYS.append(_latex_display(latex))
        if kind == "tex":
            print(latex)
    return None


def _latex_display(latex):
    """A handcalcs result, as a display entry the app renders itself (the app
    bundles KaTeX; see js/editor/math-render.js). The text version 2 puts
    between the formulas goes without its page commands."""
    text = re.sub(r"\\noindent |\\(?:begin|end)\{list\}(?:\{\}\{.*\}\\item\[\])?|\\vspace\{[^}]*\}|\\newpage\b", "", latex)
    return {"kind": "latex", "data": re.sub(r"\\(?:sub)*(?:section|paragraph)\*\{(.*)\}", r"\1", text)}


def _capture_images():
    """Open matplotlib figures not shown yet in this cell, as PNGs; then
    close them all (matplotlib-inline's flush_figures). A figure already
    shown as the cell's result, by display() or by plt.show() is skipped: it
    is the SAME figure, and emitting it here too printed the plot twice."""
    images = []
    if sys.modules.get("matplotlib") is None:
        return images
    try:
        import matplotlib.pyplot as plt
        for num in plt.get_fignums():
            fig = plt.figure(num)
            if fig in _EMITTED_FIGS:
                continue
            png = _fig_png_or_why(fig)
            if png:
                images.append(png)
        plt.close("all")
    except Exception:
        pass
    return images


# ---------------------------------------------------------------------------
# cell sources and tracebacks
# ---------------------------------------------------------------------------
_cell_seq = 0
_last_cell_file = ""  # filename of the cell being executed (for error mapping)
_registered = []      # cell filenames currently held in linecache
_REGISTERED_MAX = 200
# Code filename -> the folder that code ran in (a cell), or was linked from (a
# notebook's functions). See _home_path: a function reads its relative paths
# from there when the working folder does not have them.
_CODE_HOME = {}


def _register_cell_source(filename, code):
    """Publish a cell's source to `linecache` so `inspect.getsource` works for
    functions defined in it (handcalcs needs this) and tracebacks can show the
    offending line.

    Bounded — but never by evicting a cell that still owns live code: the
    handcalcs decorator calls inspect.getsource every time its function runs,
    and after ~200 cell runs a function defined early in the session stopped
    working with "could not get source code"."""
    linecache.cache[filename] = (
        len(code), None, [ln + "\n" for ln in code.split("\n")], filename,
    )
    _registered.append(filename)
    if len(_registered) > _REGISTERED_MAX:
        live = _live_cell_files()
        excess = len(_registered) - _REGISTERED_MAX
        dead = [f for f in _registered if f not in live and f != filename][:excess]
        for f in dead:
            linecache.cache.pop(f, None)
            _CODE_HOME.pop(f, None)
        gone = set(dead)
        _registered[:] = [f for f in _registered if f not in gone]


def _live_cell_files():
    """Cell filenames referenced by functions/classes still in the namespace
    (unwrapping decorators: functools.wraps sets __wrapped__)."""
    live = set()
    for v in list(NS.values()):
        try:
            objs = [v, getattr(v, "__wrapped__", None), getattr(v, "__func__", None)]
            if isinstance(v, type):
                objs += [getattr(m, "__func__", m) for m in list(vars(v).values())]
            for o in objs:
                c = getattr(o, "__code__", None)
                if c is not None:
                    live.add(c.co_filename)
        except Exception:
            continue
    return live


def _format_cell_tb(exc):
    """VSCode-grade error reporting: a CLEAN traceback showing only the user's
    cell frames (kernel internals hidden) plus structured location info.

    Returns (text, info); info = {"type", "msg", "line"} where line is 1-based
    WITHIN the current cell's code — the editor maps it to the document line so
    the error is clickable and precise, never a bare message without location."""
    tbe = traceback.TracebackException.from_exception(exc)
    stack = [f for f in tbe.stack if f.filename.startswith("<calc-cell")]
    line = None
    for f in stack:  # last frame INSIDE the current cell = the failing line
        if f.filename == _last_cell_file:
            line = f.lineno
    if isinstance(exc, SyntaxError) and getattr(exc, "lineno", None):
        if not exc.filename or exc.filename == _last_cell_file:
            line = exc.lineno
    if line is None:
        line = getattr(exc, "_pyx_line", None)  # handcalcs typesetting error

    # A RecursionError is ~1000 identical frames: keep three, then say so.
    groups = []
    for f in stack:
        if groups and (groups[-1][0].filename, groups[-1][0].lineno, groups[-1][0].name) \
                == (f.filename, f.lineno, f.name):
            groups[-1][1] += 1
        else:
            groups.append([f, 1])

    parts = []
    frames = []
    if stack:
        parts.append("Traceback (most recent call last):\n")
    for f, n in groups:
        name = None if f.name in ("<module>", "", None) else f.name
        where = "" if name is None else ", en %s()" % name
        for _ in range(min(n, 3)):
            parts.append("  Línea %d%s\n" % (f.lineno, where))
            if f.line:
                parts.append("    %s\n" % f.line.strip())
            frames.append({"line": f.lineno, "name": name,
                           "code": (f.line or "").strip(),
                           "cur": f.filename == _last_cell_file})
        if n > 3:
            note = "[la línea anterior se repite %d veces más]" % (n - 3)
            parts.append("  %s\n" % note)
            frames.append({"line": f.lineno, "name": name, "code": note,
                           "cur": f.filename == _last_cell_file})
    try:
        parts.extend(tbe.format_exception_only())
    except Exception:
        parts.append("%s: %s\n" % (type(exc).__name__, _safe_str(exc)))
    # Any remaining internal filenames read as plain line references.
    text = re.sub(r'File "<calc-cell-\d+>", line (\d+)', r"Línea \1", "".join(parts))
    msg = re.sub(r"\s*\(<calc-cell-\d+>, line \d+\)$", "", _safe_str(exc))
    # A name this kernel used to define implicitly: say where it went instead of
    # leaving a bare "name 'figure' is not defined".
    if isinstance(exc, NameError):
        missing = getattr(exc, "name", None)
        if missing is None:
            m = re.search(r"name '([^']+)' is not defined", _safe_str(exc))
            missing = m.group(1) if m else None
        hint = _name_hint(missing) if missing else None
        if hint:
            msg = "%s — %s" % (msg, hint)
    syntax = None
    if isinstance(exc, SyntaxError) and getattr(exc, "lineno", None):
        syntax = {
            "line": exc.lineno,
            "code": (exc.text or "").rstrip("\n"),
            "col": exc.offset or 0,
            "cur": (not exc.filename) or exc.filename == _last_cell_file,
        }
    info = {"type": type(exc).__name__, "msg": msg, "line": line,
            "frames": frames, "syntax": syntax}
    # A missing library: the app offers to install it ("Instalar …").
    # (pandas' "`Import openpyxl` failed" has it one step behind.)
    lost = exc
    if isinstance(exc, ImportError) and not isinstance(exc, ModuleNotFoundError):
        lost = exc.__cause__ or exc.__context__
    if isinstance(lost, ModuleNotFoundError) and getattr(lost, "name", None):
        info["module"] = lost.name.split(".")[0]
    # handcalcs 1 takes IPython for granted (a bare NameError).
    if isinstance(exc, NameError) and any(
            f.filename.replace("\\", "/").endswith("handcalcs/render.py") for f in tbe.stack):
        info["module"] = "IPython"
        info["msg"] = "a handcalcs le falta IPython para componer los cálculos"
    return text, info


