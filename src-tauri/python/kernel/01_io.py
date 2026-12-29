#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
Calc Python kernel.

A persistent REPL driven by the Rust backend over newline-delimited JSON on
stdin/stdout. State (variables, imports) persists across requests, like a
Jupyter kernel, so a cell can build on values defined earlier.

Requests (one JSON object per line):
    {"id": 1, "code": "x = 2+2", "cwd": "C:/docs", "reset": false}
    {"id": 2, "evals": ["x", "x*2-3/2"], "cwd": "C:/docs"}     # for \\py{...}
    {"id": 3, "lint": ["cell code", ...]}                        # squiggles
    {"id": 4, "prewarm": ["numpy", "scipy.optimize"], "cwd": ...}
    {"id": 5, "forget": ["a", "b"]}                              # dependency graph
    {"id": 6, "complete": "code", "line": 3, "col": 4, "cwd": ...} # completion (jedi)
    {"id": 7, "inspect": "code", "line": 3, "col": 4}             # signature + doc
    {"id": 8, "macro": "resultado = seleccion.upper()", "selection": "…"}
    A cell request may carry "watch": [names]; its response then lists the
    watched names whose value did not change ("unchanged") and every name bound
    to an immutable value ("immutable").

Control messages (handled while a cell is still running):
    {"type": "interrupt"}     raise KeyboardInterrupt in the running cell
    {"type": "shutdown"}      exit

Requests are READ on the main thread and EXECUTED on a worker thread. That
split is what makes a real interrupt possible: the reader keeps listening while
a cell runs, so an interrupt can be delivered to the executing thread instead of
the host having to kill the whole process and lose the session's variables.

Responses:
    {"id": 1, "ok": true, "stdout": "...", "stderr": "", "result": "4",
     "displays": [], "render": null, "images": []}
    {"id": 2, "ok": true, "evals": {"x": {"ok": true, "value": "4"}, ...}}

The protocol runs on PRIVATE file descriptors (see _isolate_protocol_fds).
fd 0 is NUL and fd 1 a pipe drained into the running cell, so neither Python
code, C extensions nor child processes can reach the JSON stream.

handcalcs support
-----------------
A cell can use the same cell magics as in Jupyter (``%%render`` / ``%%tex``).
The kernel runs the cell, then feeds its source to
``handcalcs.handcalcs.LatexRenderer`` and returns the LaTeX in the "render"
field. The compiler injects that LaTeX into the document at the cell's
position, so the calculation is typeset automatically (matching the user's
Jupyter workflow).
"""

import sys
import os
import io
import json
import re
import ast
import time
import types
import builtins
import ctypes
import base64
import queue
import threading
import warnings
import linecache
import traceback
import textwrap
import tokenize
import uuid
import weakref
from importlib.machinery import FileFinder as _FileFinder

# How this process talks to Pyx, out of reach of a cell that replaces
# json.dumps (a default indent=…): its line breaks cut every answer in two and
# the kernel looked hung from then on.
_dumps, _loads = json.dumps, json.loads

os.environ.setdefault("MPLBACKEND", "Agg")  # headless matplotlib
# plotly: with IPython importable, plotly picks the "plotly_mimetype+notebook"
# renderer, whose activation PRINTS all of plotly.js (4.8 MB) and whose HTML
# expects a notebook-global Plotly object that a Pyx output frame never has.
os.environ.setdefault("PLOTLY_RENDERER", "plotly_mimetype")
# Agg can't "show" a window; figures are captured automatically instead, so the
# warning plt.show() raises is noise (and doesn't appear in Jupyter either).
warnings.filterwarnings("ignore", message=".*non-interactive.*")
warnings.filterwarnings("ignore", message=".*cannot be shown.*")

_orig_formatwarning = warnings.formatwarning


def _pyx_formatwarning(message, category, filename, lineno, line=None):
    """A warning raised by a cell's own code names its line in the cell, not
    the kernel's internal file name (`<calc-cell-7>:4: DeprecationWarning`)."""
    if isinstance(filename, str) and filename.startswith("<calc-cell"):
        if line is None:
            line = linecache.getline(filename, lineno)
        s = "línea %s: %s: %s\n" % (lineno, category.__name__, message)
        if line and line.strip():
            s += "    %s\n" % line.strip()
        return s
    return _orig_formatwarning(message, category, filename, lineno, line)


warnings.formatwarning = _pyx_formatwarning

# Rich outputs (display(), HTML, images, video…) collected during one cell run.
DISPLAYS = []
# Figure OBJECTS already emitted during THIS cell, so the end-of-cell sweep
# does not show the same plot a second time. Objects, not pyplot numbers:
# pyplot reuses a closed figure's number, and a new figure that inherited it
# was silently dropped. Cleared at the start of every execution.
_EMITTED_FIGS = weakref.WeakSet()
_LAST_SHOWN = [None]  # last figure plt.show() closed in this cell (pyx.figure)

# Every compile() of user code allows top-level `await`, as IPython does.
_FLAGS = ast.PyCF_ALLOW_TOP_LEVEL_AWAIT
_MISSING = object()


# ---------------------------------------------------------------------------
# protocol integrity
# ---------------------------------------------------------------------------
# The JSON frames are the ONLY thing that may ever reach the real stdout.
# Frames are written through _REAL_STDOUT (a private descriptor, set in
# main()); sys.stdout/sys.stderr are the session's _OutStream objects, pointed
# at the running cell's buffer, or between cells at absorbing buffers whose
# content is surfaced with the NEXT cell's output (Jupyter-like, nothing lost).
_REAL_STDOUT = None  # set once in main()


class _CellIO(io.StringIO):
    """StringIO with the attributes libraries probe on sys.stdout (pandas,
    tqdm… read .encoding; StringIO lacks it)."""
    encoding = "utf-8"
    errors = "strict"


_BG_OUT = _CellIO()  # stray background stdout between requests
_BG_ERR = _CellIO()  # stray background stderr (thread tracebacks…)
_IDLE_CAP = 1 << 20  # at most 1 MB of between-cells output is kept
_STREAM_CAP = 1 << 20  # a cell's stdout/stderr beyond this is trimmed


def _drain(buf):
    v = buf.getvalue()
    if v:
        buf.seek(0)
        buf.truncate()
    return v


class _OutStream(io.TextIOBase):
    """THE sys.stdout / sys.stderr of the session (ipykernel's OutStream).

    It never changes; the kernel re-points it at the running cell's buffer and
    back at the idle buffer. A new StringIO per cell used to BE sys.stdout, so
    anything that kept a reference to it — a logging.basicConfig() handler, a
    tqdm bar, `def f(out=sys.stdout)`, loguru, rich — wrote into the dead
    buffer of the cell that created it, and its output silently vanished from
    every later cell. A cell cannot close it either."""
    encoding = "utf-8"
    errors = "strict"

    def __init__(self, name, fd, idle):
        super().__init__()
        self.name = "<%s>" % name
        self._fd = fd
        self._idle = idle
        self._target = idle
        self._lock = threading.Lock()

    def writable(self):
        return True

    def isatty(self):
        return False

    def fileno(self):
        # fd 1 is the kernel's capture pipe and fd 2 the stderr the app
        # drains: never the protocol, so `subprocess.run(..., stdout=
        # sys.stdout)` and `faulthandler.enable()` work as in Jupyter.
        return self._fd

    def write(self, s):
        if not isinstance(s, str):
            raise TypeError("write() argument must be str, not %s" % type(s).__name__)
        with self._lock:
            t = self._target
            if t is self._idle and t.tell() > _IDLE_CAP:
                return len(s)  # runaway background printer: never grow forever
            return t.write(s)

    def flush(self):
        pass

    def close(self):
        pass

    @property
    def closed(self):
        return False

    def point_to(self, buf):
        with self._lock:
            self._target = buf


_STDOUT = _OutStream("stdout", 1, _BG_OUT)
_STDERR = _OutStream("stderr", 2, _BG_ERR)


def _safe_str(obj):
    """str() that cannot fail (an exception whose __str__ raises used to
    replace the user's error with the kernel's own traceback)."""
    try:
        s = str(obj)
        return s if isinstance(s, str) else repr(s)
    except BaseException:
        return "<str() falló: %s>" % type(obj).__name__


# ---- fd-level isolation of the protocol -----------------------------------
_FD_SYNC = b"\x1bPYX-FD-SYNC\x1b"
_fd_synced = threading.Event()
_fd_pump_alive = False


def _isolate_protocol_fds():
    """Move the protocol to PRIVATE, non-inheritable descriptors.

    fd 1 used to BE the protocol pipe: os.write(1, …), C printf, solver logs
    (HiGHS), and every child process that inherits the standard handles
    (os.system, subprocess without capture, multiprocessing workers) wrote
    straight into the JSON stream; a missing newline or cp850 bytes then hung
    or killed the app. fd 0 WAS the request pipe: a child that reads stdin
    (findstr, `set /p`, a script's input()) ate the app's requests, including
    the interrupt.

    Now fd 0 is NUL (readers get EOF at once) and fd 1 is a pipe the kernel
    drains into the running cell's output. os.dup2 on fds 0-2 also updates the
    Win32 standard handles that child processes inherit."""
    global _fd_pump_alive
    proto_in = os.dup(0)    # PEP 446: not inheritable by children
    proto_out = os.dup(1)
    nul = os.open(os.devnull, os.O_RDONLY)
    os.dup2(nul, 0)
    os.close(nul)
    r, w = os.pipe()
    os.dup2(w, 1)
    os.close(w)
    _fd_pump_alive = True
    threading.Thread(target=_pump_fd1, args=(r,), daemon=True, name="pyx-fd1").start()
    return proto_in, proto_out


def _decode_fd_bytes(b):
    try:
        return b.decode("utf-8")
    except UnicodeDecodeError:
        # cmd.exe & co. write in the console's OEM code page (cp850 here).
        try:
            return b.decode("oem", "replace")
        except Exception:
            return b.decode("utf-8", "replace")


def _utf8_complete(b, n):
    """Largest index <= n such that b[:index] does not end mid UTF-8 char."""
    for back in range(1, min(4, n) + 1):
        c = b[n - back]
        if c < 0x80:
            return n
        if c >= 0xC0:
            need = 2 if c < 0xE0 else 3 if c < 0xF0 else 4
            return n if back >= need else n - back
    return n


def _pump_fd1(rfd):
    # A blocking read is safe HERE (unlike on the request pipe, see
    # _request_lines): a DLL's CRT start-up only queries the STANDARD
    # handles, and this is the private read end of the capture pipe.
    global _fd_pump_alive
    buf = b""
    try:
        while True:
            try:
                chunk = os.read(rfd, 65536)
            except OSError:
                return
            if not chunk:
                return
            buf += chunk
            while True:
                i = buf.find(_FD_SYNC)
                if i < 0:
                    break
                if i:
                    _STDOUT.write(_decode_fd_bytes(buf[:i]))
                buf = buf[i + len(_FD_SYNC):]
                _fd_synced.set()
            # keep a possible partial marker / partial UTF-8 char for later
            keep = 0
            for n in range(len(_FD_SYNC) - 1, 0, -1):
                if buf.endswith(_FD_SYNC[:n]):
                    keep = n
                    break
            cut = _utf8_complete(buf, len(buf) - keep)
            if cut > 0:
                _STDOUT.write(_decode_fd_bytes(buf[:cut]))
                buf = buf[cut:]
    finally:
        _fd_pump_alive = False


def _sync_fd1(timeout=0.5):
    """Wait until everything written to fd 1 so far reached the cell."""
    if not _fd_pump_alive:
        return
    _fd_synced.clear()
    try:
        os.write(1, _FD_SYNC)
    except OSError:
        return
    _fd_synced.wait(timeout)


class _StdinGuard:
    """input() would otherwise read the NEXT JSON request from the pipe and
    desynchronize the protocol (request eaten, response never sent). Raise a
    clear error instead, like Jupyter's StdinNotImplementedError."""
    encoding = "utf-8"
    errors = "strict"
    closed = False
    def isatty(self):
        return False
    def close(self):
        pass
    def fileno(self):
        raise io.UnsupportedOperation("fileno")
    def _no(self, *_a, **_k):
        raise RuntimeError(
            "input()/sys.stdin no está disponible en las celdas de Pyx; "
            "asigna los valores directamente en el código."
        )
    read = readline = readlines = __next__ = _no
    def __iter__(self):
        return self


def _patch_console_input():
    """getpass.getpass() and msvcrt.getwch() read the (hidden, windowless)
    CONSOLE, not stdin: they blocked forever in C, beyond the reach of a soft
    interrupt. Fail fast like input() does."""
    def _no_console(*_a, **_k):
        raise RuntimeError(
            "getpass()/msvcrt.getch() no están disponibles en las celdas de Pyx "
            "(no hay consola); asigna el valor directamente en el código.")
    try:
        import getpass
        getpass.getpass = _no_console
    except Exception:
        pass
    if os.name == "nt":
        try:
            import msvcrt
            for n in ("getch", "getwch", "getche", "getwche"):
                setattr(msvcrt, n, _no_console)
        except Exception:
            pass


# ---------------------------------------------------------------------------
# figures and library show() functions
# ---------------------------------------------------------------------------
def _fig_png(fig):
    """PNG of a figure the way matplotlib-inline makes it: at the figure's own
    dpi (Pyx's 110 when the user left matplotlib's default untouched)."""
    dpi = getattr(fig, "dpi", None) or 100
    mpl = sys.modules.get("matplotlib")
    try:
        if mpl is not None and dpi == mpl.rcParamsDefault["figure.dpi"]:
            dpi = 110
    except Exception:
        pass
    buf = io.BytesIO()
    fig.savefig(buf, format="png", dpi=dpi, bbox_inches="tight")
    return base64.b64encode(buf.getvalue()).decode("ascii")


def _fig_png_or_why(fig):
    """The figure's PNG, or None after saying in the cell why it could not be
    drawn. matplotlib only finds out here that a title has broken math or that
    a size is impossible: the figure, and every one after it, just vanished."""
    try:
        return _fig_png(fig)
    except Exception as e:
        sys.stderr.write("La figura %s no se pudo dibujar: %s: %s\n" % (
            getattr(fig, "number", ""), type(e).__name__, _safe_str(e).strip()))
        return None


def _flush_figures():
    """matplotlib-inline's show(): every open figure not shown yet is emitted
    HERE, in order, and all are closed, so the next plt.plot() starts a new
    figure (a loop with plt.show() gives one picture per iteration, and text
    printed between two plots stays between them)."""
    plt_mod = sys.modules.get("matplotlib.pyplot")
    if plt_mod is None:
        return
    try:
        for num in plt_mod.get_fignums():
            fig = plt_mod.figure(num)
            if fig in _EMITTED_FIGS:
                continue
            _EMITTED_FIGS.add(fig)
            png = _fig_png_or_why(fig)
            if png:
                DISPLAYS.append(_mark({"kind": "image", "data": png}))
                _LAST_SHOWN[0] = fig
        plt_mod.close("all")
    except Exception:
        pass


def _patch_mpl_show():
    """plt.show() -> show the open figures now (Jupyter inline semantics).
    Tolerates being called while pyplot is still half-initialized (the import
    hook fires during matplotlib's own internal imports)."""
    plt_mod = sys.modules.get("matplotlib.pyplot")
    show = getattr(plt_mod, "show", None) if plt_mod is not None else None
    if show is not None and getattr(show, "__name__", "") != "_pyx_show_figs":
        def _pyx_show_figs(*_a, **_k):
            _flush_figures()
        plt_mod.show = _pyx_show_figs


def _patch_plotly_show():
    """plotly fig.show() opens the system BROWSER by default — route it to an
    in-app rich display instead (interactive hover/zoom/3D inside Pyx).

    Reads the ALREADY-LOADED module from sys.modules; it must NOT import
    anything itself, or the import hook would re-fire and recurse forever."""
    bd = sys.modules.get("plotly.basedatatypes")
    base_figure = getattr(bd, "BaseFigure", None) if bd is not None else None
    if base_figure is not None and getattr(base_figure.show, "__name__", "") != "_pyx_show":
        def _pyx_show(self, *_a, **_k):
            DISPLAYS.append({
                "kind": "html",
                "data": self.to_html(include_plotlyjs="cdn", full_html=False),
            })
        base_figure.show = _pyx_show
    # plotly.io.show(fig, renderer="browser") starts a local web server and
    # WAITS for a browser to fetch the page: the cell never finished. Every
    # renderer shows the figure in-app instead.
    #
    # plotly.io loads `show` lazily, through a module __getattr__, the first
    # time it is used — after the import hook has already run. Wrap that
    # loader, so the patch lands the moment `show` exists.
    pio_mod = sys.modules.get("plotly.io")
    lazy = getattr(pio_mod, "__dict__", {}).get("__getattr__") if pio_mod is not None else None
    if callable(lazy) and not getattr(lazy, "_pyx", False):
        def _pyx_lazy(name, _orig=lazy):
            value = _orig(name)
            if name == "show":
                _patch_plotly_show()
                rdm = sys.modules.get("plotly.io._renderers")
                value = getattr(rdm, "show", value)
            return value
        _pyx_lazy._pyx = True
        try:
            pio_mod.__getattr__ = _pyx_lazy
        except Exception:
            pass
    rd = sys.modules.get("plotly.io._renderers")
    show = getattr(rd, "show", None) if rd is not None else None
    if show is not None and getattr(show, "__name__", "") != "_pyx_pio_show":
        def _pyx_pio_show(fig, renderer=None, validate=True, **_k):
            pio = sys.modules.get("plotly.io")
            DISPLAYS.append({"kind": "html", "data": pio.to_html(
                fig, include_plotlyjs="cdn", full_html=False, validate=validate)})
        try:
            rd.show = _pyx_pio_show
            pio = sys.modules.get("plotly.io")
            if pio is not None and "show" in vars(pio):
                pio.show = _pyx_pio_show
        except Exception:
            pass
    # init_notebook_mode() prints a require.js loader that later outputs then
    # wait for — and they stayed blank. Pyx needs no notebook mode.
    off = sys.modules.get("plotly.offline.offline")
    init = getattr(off, "init_notebook_mode", None) if off is not None else None
    if init is not None and getattr(init, "__name__", "") != "_pyx_init_nb":
        def _pyx_init_nb(*_a, **_k):
            return None
        try:
            off.init_notebook_mode = _pyx_init_nb
            top = sys.modules.get("plotly.offline")
            if top is not None:
                top.init_notebook_mode = _pyx_init_nb
        except Exception:
            pass


def _patch_bokeh_show():
    """bokeh.io.show() writes an HTML file and opens the system browser; in
    notebook mode it needs BokehJS loaded in the same page, which a sandboxed
    per-output frame never has. Emit a self-contained HTML display instead."""
    def _pyx_bokeh_show(obj, *_a, **_k):
        from bokeh.embed import file_html
        from bokeh.resources import CDN
        DISPLAYS.append({"kind": "html", "data": file_html(obj, CDN)})
    _pyx_bokeh_show.__name__ = "_pyx_bokeh_show"
    for name in ("bokeh.io", "bokeh.io.showing", "bokeh.plotting"):
        m = sys.modules.get(name)
        cur = getattr(m, "show", None) if m is not None else None
        if cur is not None and getattr(cur, "__name__", "") != "_pyx_bokeh_show":
            try:
                m.show = _pyx_bokeh_show
            except Exception:
                pass


def _main_global_in(data):
    """Name of the first `__main__.<name>` reference in a pickle, or None."""
    import pickletools
    strings = []
    try:
        for op, arg, _pos in pickletools.genops(data):
            n = op.name
            if n == "GLOBAL":
                mod, _, name = str(arg).partition(" ")
                if mod == "__main__":
                    return name
            elif n in ("SHORT_BINUNICODE", "BINUNICODE", "BINUNICODE8", "UNICODE"):
                strings.append(arg)
            elif n == "STACK_GLOBAL":
                if len(strings) >= 2 and strings[-2] == "__main__":
                    return strings[-1]
    except Exception:
        return None
    return None


_MAIN_BYTES = re.compile(b"__main__")


def _patch_mp_pickler():
    """With a real __main__, a function/class defined in a cell pickles by
    reference (`__main__.f`) — as in Jupyter — but a spawn child cannot import
    it: the worker dies unpickling the task and Pool.map() waits forever
    (Jupyter on Windows hangs the same way). Refuse it in the PARENT instead,
    with an explanation. Only pickles that mention b"__main__" pay the scan."""
    red = sys.modules.get("multiprocessing.reduction")
    fp = getattr(red, "ForkingPickler", None) if red is not None else None
    if fp is None or getattr(fp.dumps, "_pyx", False):
        return
    orig = fp.dumps.__func__

    def dumps(cls, obj, protocol=None):
        buf = orig(cls, obj, protocol)
        # re searches the buffer in place: a 100 MB array sent to a worker is
        # not copied just to look for a module name.
        if _MAIN_BYTES.search(buf):
            raw = bytes(buf)
            mp = sys.modules.get("multiprocessing")
            try:
                method = mp.get_start_method(allow_none=True) or mp.get_all_start_methods()[0]
            except Exception:
                method = "spawn"
            name = _main_global_in(raw) if method != "fork" else None
            if name:
                import pickle
                # Release the buffer first: a live export of the BytesIO in
                # the traceback's frame made the garbage collector print
                # "BufferError: Existing exports of data" into a LATER cell.
                try:
                    buf.release()
                except Exception:
                    pass
                del buf
                raise pickle.PicklingError(
                    "'%s' está definido en una celda: los procesos hijos (multiprocessing, "
                    "ProcessPoolExecutor) no pueden importarlo. Muévelo a un archivo .py e "
                    "impórtalo, o usa joblib.Parallel (lo envía por valor)." % name)
        return buf

    dumps._pyx = True
    fp.dumps = classmethod(dumps)


# ---------------------------------------------------------------------------
# import hook
# ---------------------------------------------------------------------------
_in_import_patch = False


def _may_load(name, args, kwargs):
    """Could this import statement execute module code? False for a plain
    cache hit — the common case, a library's function-level `import x` run
    in a hot loop — which must stay as cheap as the builtin import."""
    fromlist = args[2] if len(args) > 2 else kwargs.get("fromlist")
    level = args[3] if len(args) > 3 else kwargs.get("level", 0)
    if level:
        g = args[0] if args else kwargs.get("globals")
        pkg = (g or {}).get("__package__") if isinstance(g, dict) else None
        if not pkg:
            return True
        bits = pkg.rsplit(".", level - 1)
        if len(bits) < level:
            return True
        name = bits[0] + "." + name if name else bits[0]
    m = sys.modules.get(name)
    if m is None:
        return True
    for f in fromlist or ():
        if isinstance(f, str) and f != "*" and not hasattr(m, f):
            return True
    return False


def _install_import_hook():
    """Adapt libraries the moment they are imported (matplotlib/plotly/bokeh
    show(), IPython's get_ipython/display, multiprocessing's pickler), so even
    a single cell that imports AND shows stays in-app; and keep the process
    state a library sets up while loading (see _keep_library_changes).

    Guarded by a re-entrancy flag and try/except: a failed adaptation must
    never turn into an ImportError in the user's cell."""
    import builtins
    if getattr(builtins.__import__, "__name__", "") == "_pyx_import":
        return
    _orig_import = builtins.__import__
    depth = threading.local()

    def _pyx_import(name, *args, **kwargs):
        d = getattr(depth, "n", 0)
        before = None
        if d == 0:
            try:
                if _may_load(name, args, kwargs):
                    before = _import_state()
            except Exception:
                before = None
        depth.n = d + 1
        try:
            mod = _orig_import(name, *args, **kwargs)
        finally:
            depth.n = d
            if before is not None:
                try:
                    _keep_library_changes(before)
                except Exception:
                    pass
        if _MAGIC_OWNERS or "handcalcs" in sys.modules:
            level = args[3] if len(args) > 3 else kwargs.get("level", 0)
            if not level:
                _activate_magics(name, args[2] if len(args) > 2 else kwargs.get("fromlist"))
        global _in_import_patch
        if not _in_import_patch:
            _in_import_patch = True
            try:
                root = name.split(".", 1)[0]
                if root == "matplotlib":
                    _patch_mpl_show()
                elif root == "plotly":
                    _patch_plotly_show()
                elif root == "bokeh":
                    _patch_bokeh_show()
                elif root in ("multiprocessing", "concurrent", "joblib"):
                    _patch_mp_pickler()
                elif root == "IPython":
                    # Done here, not lazily: `from IPython import get_ipython`
                    # binds the value the instant IPython finishes loading.
                    _patch_ipython_shell()
                if before is not None:
                    _after_toplevel_import()
            except Exception:
                pass
            finally:
                _in_import_patch = False
        return mod

    _pyx_import.__name__ = "_pyx_import"
    builtins.__import__ = _pyx_import


def _after_toplevel_import():
    """Runs after every OUTERMOST import statement that loaded something."""
    if (_ASYNC_LOOP is None and "asyncio" in sys.modules
            and threading.get_ident() == _exec_tid):
        _event_loop()  # asyncio.get_event_loop() works in a cell
    if _REAL is None and _ipython_ready():
        # `from IPython.display import display` must work right away:
        # IPython's display() prints the repr unless a shell is initialized.
        _real_shell()
    _snapshot_libraries()


# Persistent namespace shared by every cell in this kernel session. It is the
# __dict__ of a real module installed as sys.modules["__main__"] (IPython's
# user_module): __name__ == "__main__" in a cell, functions and classes defined
# in cells have __module__ == "__main__", so pickle, joblib.dump, enum,
# typing.get_type_hints and `if __name__ == "__main__":` behave as in Jupyter,
# and DeprecationWarnings raised by the cell's own code are shown.
_USER_MAIN = types.ModuleType("__main__")
NS = _USER_MAIN.__dict__


def _init_user_ns():
    import builtins
    NS.update({"__name__": "__main__", "__builtins__": builtins,
               "__doc__": None, "__package__": None, "__loader__": None,
               "__spec__": None})


_init_user_ns()


