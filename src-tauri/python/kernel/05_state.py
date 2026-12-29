# ---------------------------------------------------------------------------
# a reset is a fresh session: library settings and process state
# ---------------------------------------------------------------------------
def _reset_library_state():
    """Put the configuration that libraries keep INSIDE their modules back to
    what a freshly started interpreter would have.

    Emptying NS is not a fresh session on its own. A library imported once
    stays in sys.modules for the life of the kernel, and so does any setting
    stored in the module itself. handcalcs keeps every `handcalcs.set_option`
    in a module-level dict, so one `set_option("math_environment_start",
    "gathered")` — in a test line deleted since, or in ANOTHER open document,
    since all documents share this kernel — kept typesetting every later
    %%render cell with `gathered`. That environment has a single centred
    column, TeX turns each `&` into a new row, and `a = 2` came out as `a` on
    one line and `= 2` on the next, with nothing in the document to explain it.

    Each library is restored the way it initialises itself, so a default the
    user saved on purpose (`handcalcs.save_config()`, their matplotlibrc) is
    kept, and a library that was never imported is not imported here."""
    g = sys.modules.get("handcalcs.global_config")
    if g is not None:
        try:
            fresh = g._load_global_config(g._config_file)
            # In place: handcalcs' other modules hold this very dict object.
            g._config.clear()
            g._config.update(fresh)
        except Exception:
            pass
    g = sys.modules.get("handcalcs.config")  # version 2
    if g is not None:
        try:
            g._config = g._load_config()
        except Exception:
            pass
    h = sys.modules.get("handcalcs.handcalcs")
    if h is not None and "dec_sep" in vars(h.LatexRenderer):
        try:
            del h.LatexRenderer.dec_sep  # set only by the %decimal_separator magic
        except Exception:
            pass
    fap = sys.modules.get("forallpeople")
    if fap is not None:
        # forallpeople keeps the active environment (si.environment(...)) in a
        # module-level singleton and, with top_level=True, pushes every unit
        # into BUILTINS: both survived NS.clear(). Forget the module so the
        # document's next `import forallpeople` starts from the SI base (the
        # builtins it pushed are taken back by _restore_process_state).
        try:
            for n in [n for n in sys.modules
                      if n == "forallpeople" or n.startswith("forallpeople.")]:
                del sys.modules[n]
        except Exception:
            pass
    mpl = sys.modules.get("matplotlib")
    if mpl is not None:
        try:
            # rcParamsOrig is what matplotlib loaded at import (its defaults
            # plus the user's matplotlibrc). The backend stays as it is: the
            # kernel is headless and switching it mid-session is not a reset.
            skip = {"backend", "backend_fallback", "interactive"}
            orig = {k: v for k, v in mpl.rcParamsOrig.items() if k not in skip}
            with warnings.catch_warnings():
                warnings.simplefilter("ignore")
                mpl.rcParams.update(orig)
        except Exception:
            pass
        plt_mod = sys.modules.get("matplotlib.pyplot")
        if plt_mod is not None:
            try:
                plt_mod.close("all")
            except Exception:
                pass
        # matplotlib.use("pdf") in a line since deleted: back to the headless
        # backend the kernel captures figures with. Read raw — asking
        # matplotlib for the backend may RESOLVE (import) one.
        try:
            raw = dict.__getitem__(mpl.rcParams, "backend")
            if isinstance(raw, str) and raw.lower() != "agg":
                if plt_mod is not None:
                    plt_mod.switch_backend("agg")
                else:
                    mpl.rcParams["backend"] = "agg"
        except Exception:
            pass


_PROC0 = None      # process state snapshot, taken in main() before any cell
_LIB_FILTERS = []  # warning filters installed by library imports
_LIB0 = {}         # per-library defaults, taken the first time each is imported


def _snapshot_process_state():
    import builtins
    import gc
    import locale
    global _PROC0
    _PROC0 = {
        "path": list(sys.path),
        "environ": dict(os.environ),
        "recursion": sys.getrecursionlimit(),
        "int_digits": getattr(sys, "get_int_max_str_digits", lambda: None)(),
        "switch": sys.getswitchinterval(),
        "warn_filters": list(warnings.filters),
        "showwarning": warnings.showwarning,
        "formatwarning": warnings.formatwarning,
        "builtins": dict(builtins.__dict__),
        "excepthook": sys.excepthook,
        "thread_excepthook": threading.excepthook,
        "gc": gc.isenabled(),
        "gc_threshold": gc.get_threshold(),
        "locale": {},
        "modules": set(sys.modules),
    }
    for c in ("LC_CTYPE", "LC_COLLATE", "LC_MONETARY", "LC_NUMERIC", "LC_TIME"):
        try:
            cat = getattr(locale, c)
            _PROC0["locale"][cat] = locale.setlocale(cat)
        except Exception:
            pass


def _import_state():
    import builtins
    return (list(warnings.filters), list(sys.path), dict(os.environ),
            dict(builtins.__dict__))


def _keep_library_changes(before):
    """What a LIBRARY sets up while it is being imported — a warning filter,
    a sys.path entry, an environment variable, a builtin — stays after a
    reset: the library stays loaded and relies on it. Only what the
    document's own code did is undone."""
    p = _PROC0
    if p is None:
        return
    import builtins
    f0, path0, env0, b0 = before
    for f in warnings.filters:
        if f not in f0 and f not in _LIB_FILTERS:
            _LIB_FILTERS.append(f)
    for e in sys.path:
        if e not in path0 and e not in p["path"]:
            p["path"].append(e)
    for k, v in os.environ.items():
        if env0.get(k) != v:
            p["environ"][k] = v
    for k, v in builtins.__dict__.items():
        if b0.get(k, _MISSING) is not v:
            p["builtins"][k] = v


def _snapshot_libraries():
    """Defaults of libraries whose options are module-level, recorded the
    first time the session imports them (so a library never imported is
    never touched) — right after the import statement, before the cell that
    imported it can change anything."""
    np = sys.modules.get("numpy")
    if np is not None and "numpy" not in _LIB0:
        try:
            _LIB0["numpy"] = (np.get_printoptions(), np.geterr())
        except Exception:
            pass
    # plotly.io loads these lazily, and loading _renderers imports IPython and
    # nbformat (~1 s): only read what the document itself already loaded.
    pio = sys.modules.get("plotly.io")
    if pio is not None:
        if "plotly_tpl" not in _LIB0 and "plotly.io._templates" in sys.modules:
            try:
                _LIB0["plotly_tpl"] = sys.modules["plotly.io._templates"].templates.default
            except Exception:
                pass
        if "plotly_rnd" not in _LIB0 and "plotly.io._renderers" in sys.modules:
            try:
                _LIB0["plotly_rnd"] = sys.modules["plotly.io._renderers"].renderers.default
            except Exception:
                pass
    pint = sys.modules.get("pint")
    if pint is not None and "pint" not in _LIB0:
        try:
            _LIB0["pint"] = pint.application_registry.get()
        except Exception:
            pass
    mpm = sys.modules.get("mpmath")
    if mpm is not None and "mpmath" not in _LIB0:
        try:
            _LIB0["mpmath"] = (mpm.mp.prec, mpm.mp.pretty)
        except Exception:
            pass
    lg = sys.modules.get("logging")
    if lg is not None and "logging" not in _LIB0:
        try:
            root = lg.getLogger()
            _LIB0["logging"] = (root.level, list(root.handlers), lg.root.manager.disable)
        except Exception:
            pass


def _restore_process_state():
    """Undo what the previous run did to the PROCESS, so a compile's output
    cannot depend on code that is no longer in the document:
    np.seterr(all='raise'), warnings.simplefilter('error'), a Spanish locale,
    logging handlers, pd.set_option, sympy's global evaluate=False,
    decimal precision, sys.setrecursionlimit, os.environ, builtins…"""
    import builtins
    import gc
    p = _PROC0
    if p is None:
        return
    sys.path[:] = p["path"]
    if os.environ != p["environ"]:
        for k in [k for k in os.environ if k not in p["environ"]]:
            try:
                del os.environ[k]
            except Exception:
                pass
        for k, v in p["environ"].items():
            if os.environ.get(k) != v:
                try:
                    os.environ[k] = v
                except Exception:
                    pass
    try:
        sys.setrecursionlimit(p["recursion"])
    except Exception:
        pass
    if p["int_digits"] is not None:
        try:
            sys.set_int_max_str_digits(p["int_digits"])
        except Exception:
            pass
    sys.setswitchinterval(p["switch"])
    keep = p["warn_filters"] + _LIB_FILTERS
    warnings.filters[:] = [f for f in warnings.filters if f in keep] + [
        f for f in p["warn_filters"] if f not in warnings.filters]
    try:
        warnings._filters_mutated()
    except Exception:
        pass
    warnings.showwarning = p["showwarning"]
    warnings.formatwarning = p["formatwarning"]
    b0 = p["builtins"]
    for k in list(builtins.__dict__):
        if k not in b0:
            del builtins.__dict__[k]
    for k, v in b0.items():
        if builtins.__dict__.get(k, _MISSING) is not v:
            builtins.__dict__[k] = v
    sys.excepthook = p["excepthook"]
    threading.excepthook = p["thread_excepthook"]
    (gc.enable if p["gc"] else gc.disable)()
    gc.set_threshold(*p["gc_threshold"])
    lg = sys.modules.get("logging")
    if lg is not None and "logging" in _LIB0:
        level, handlers, disable = _LIB0["logging"]
        root = lg.getLogger()
        for h in list(root.handlers):
            if h not in handlers:
                root.removeHandler(h)
                try:
                    h.close()
                except Exception:
                    pass
        root.setLevel(level)
        lg.disable(disable)
    if sys.modules.get("locale") is not None:
        import locale
        for c, v in p["locale"].items():
            try:
                if locale.setlocale(c) != v:
                    locale.setlocale(c, v)
            except Exception:
                pass
    dec = sys.modules.get("decimal")
    if dec is not None:
        dec.setcontext(dec.Context())  # a fresh thread's context
    sock = sys.modules.get("socket")
    if sock is not None:
        sock.setdefaulttimeout(None)
    rnd = sys.modules.get("random")
    if rnd is not None:
        rnd.seed()  # fresh-interpreter state: seeded from os.urandom
    # fake / non-module entries a cell pushed into sys.modules
    for name in list(sys.modules):
        if name not in p["modules"] and not isinstance(sys.modules.get(name), types.ModuleType):
            sys.modules.pop(name, None)
    np = sys.modules.get("numpy")
    if np is not None:
        if "numpy" in _LIB0:
            po, er = _LIB0["numpy"]
            try:
                np.set_printoptions(**po)
                np.seterr(**er)
                np.seterrcall(None)
            except Exception:
                pass
        try:
            np.random.seed()  # legacy global RandomState: fresh entropy
        except Exception:
            pass
    pd = sys.modules.get("pandas")
    if pd is not None:
        try:
            with warnings.catch_warnings():
                warnings.simplefilter("ignore")
                pd.reset_option("all")
        except Exception:
            pass
    sp = sys.modules.get("sympy")
    if sp is not None:
        try:
            from sympy.printing.printer import Printer
            Printer._global_settings.clear()
            from sympy.core.parameters import global_parameters as gp
            gp.evaluate = True
            gp.distribute = True
            gp.exp_is_pow = False
        except Exception:
            pass
    if "plotly_tpl" in _LIB0 and "plotly.io._templates" in sys.modules:
        try:
            sys.modules["plotly.io._templates"].templates.default = _LIB0["plotly_tpl"]
        except Exception:
            pass
    if "plotly_rnd" in _LIB0 and "plotly.io._renderers" in sys.modules:
        try:
            sys.modules["plotly.io._renderers"].renderers.default = _LIB0["plotly_rnd"]
        except Exception:
            pass
    if "pint" in _LIB0 and sys.modules.get("pint") is not None:
        try:
            sys.modules["pint"].application_registry.set(_LIB0["pint"])
        except Exception:
            pass
    if "mpmath" in _LIB0 and sys.modules.get("mpmath") is not None:
        try:
            mp = sys.modules["mpmath"].mp
            mp.prec, mp.pretty = _LIB0["mpmath"]  # mp.dps = 50 in a deleted line
        except Exception:
            pass


_ROOTS_CACHE = None


def _installed_roots():
    """Folders of the interpreter's own library and site-packages."""
    global _ROOTS_CACHE
    if _ROOTS_CACHE is not None:
        return _ROOTS_CACHE
    import site
    import sysconfig
    roots = set()
    for key in ("stdlib", "platstdlib", "purelib", "platlib"):
        p = sysconfig.get_paths().get(key)
        if p:
            roots.add(os.path.normcase(os.path.abspath(p)))
    try:
        roots.add(os.path.normcase(os.path.abspath(site.getusersitepackages())))
    except Exception:
        pass
    for p in getattr(site, "getsitepackages", lambda: [])():
        roots.add(os.path.normcase(os.path.abspath(p)))
    _ROOTS_CACHE = roots
    return roots


def _purge_user_modules(roots):
    """Forget modules loaded from the document's folder (helper.py next to
    the document, a src/ package) or from a folder the document added to
    sys.path. A fresh session imports them from disk again; keeping them
    meant a compile kept running the version of the helper that was on disk
    the first time — edit, compile, same old result.

    Never a module of the Python installation (a venv INSIDE the project
    folder included), and never a package with a compiled extension: its C
    part cannot be loaded twice in one process."""
    norm = []
    for r in roots:
        if not r:
            continue
        try:
            n = os.path.normcase(os.path.abspath(r))
        except Exception:
            continue
        if "site-packages" in n or "dist-packages" in n:
            continue
        norm.append(n.rstrip("\\/") + os.sep)
    if not norm:
        return
    installed = [r + os.sep for r in _installed_roots()]
    doomed = {}
    compiled = set()
    for name, mod in list(sys.modules.items()):
        f = getattr(mod, "__file__", None)
        if not isinstance(f, str) or not f:
            continue
        nf = os.path.normcase(os.path.abspath(f))
        if any(nf.startswith(r) for r in installed):
            continue
        if not any(nf.startswith(r) for r in norm):
            continue
        top = name.split(".", 1)[0]
        if nf.endswith((".pyd", ".so", ".dll", ".dylib")):
            compiled.add(top)
            continue
        doomed[name] = top
    purged = [n for n, top in doomed.items() if top not in compiled]
    for name in purged:
        sys.modules.pop(name, None)
    if purged:
        # Only the project's own finders: a full invalidate_caches() would
        # make every later import re-list every site-packages folder.
        for r in norm:
            fnd = sys.path_importer_cache.get(r.rstrip("\\/"))
            if fnd is not None and hasattr(fnd, "invalidate_caches"):
                try:
                    fnd.invalidate_caches()
                except Exception:
                    pass


def _lint_compile(code):
    """compile() for the editor's squiggles, understanding what the kernel
    itself executes: the %%render/%%tex line is not Python, top-level await
    is allowed, and IPython lines (%magic, !cmd, x = !cmd, obj?) are blanked —
    line numbers preserved — so only REAL errors are reported, at their real
    line (a typo inside a %%render cell used to be reported on the magic
    line, line 1)."""
    # full compile (not ONLY_AST): 'return' outside function, nonlocal at
    # module level, misplaced __future__... are compiler-stage errors
    m = _detect_magic(code)
    if m is not None:
        lines = code.split("\n")
        lines[m["magic_idx"]] = ""
        code = "\n".join(lines)
    try:
        return compile(code, "<lint>", "exec", _FLAGS)
    except SyntaxError:
        if not _IPY_SYNTAX.search(code):
            raise
    lines = code.split("\n")
    first = next((ln.strip() for ln in lines if ln.strip()), "")
    if first.startswith("%%"):
        return None  # a cell magic's body need not be Python (%%bash, %%html)
    out = []
    for ln in lines:
        s = ln.lstrip()
        ind = ln[:len(ln) - len(s)]
        if s.startswith(("%", "!")) or (re.search(r"\?\??\s*$", s) and not s.startswith("#")):
            out.append(ind + "pass")
        elif re.search(r"=\s*!", ln):
            out.append(re.sub(r"=\s*!.*$", "= None", ln))
        else:
            out.append(ln)
    return compile("\n".join(out), "<lint>", "exec", _FLAGS)


_DOC_DIR = None      # the project folder, on sys.path[0] like Jupyter's ''
_USER_CWD = None     # where the last cell's os.chdir() left the session
_FRESH_DETAILS = None


def _fresh_loader_details():
    """FileFinder loaders for the document's folder: extensions and bytecode
    as usual, but .py files always compiled from SOURCE."""
    global _FRESH_DETAILS
    if _FRESH_DETAILS is None:
        from importlib.machinery import (
            SourceFileLoader, ExtensionFileLoader, SourcelessFileLoader,
            EXTENSION_SUFFIXES, SOURCE_SUFFIXES, BYTECODE_SUFFIXES)

        class _FreshSourceLoader(SourceFileLoader):
            def get_code(self, fullname):
                path = self.get_filename(fullname)
                return self.source_to_code(self.get_data(path), path)

        _FRESH_DETAILS = [(ExtensionFileLoader, EXTENSION_SUFFIXES),
                          (_FreshSourceLoader, SOURCE_SUFFIXES),
                          (SourcelessFileLoader, BYTECODE_SUFFIXES)]
    return _FRESH_DETAILS


def _project_path_hook(path):
    """The document's own modules (helper.py, a src/ package) are imported
    from SOURCE, never from a cached .pyc. CPython trusts a .pyc when the
    source's mtime in WHOLE SECONDS and its size match, so a constant changed
    from 1.5 to 2.5 and compiled within the same second ran the old bytecode.
    It also leaves no __pycache__ litter in the user's folder. Libraries —
    a virtual environment inside the project included — keep their .pyc."""
    # Runs INSIDE the import machinery: it must import nothing itself (an
    # import here asks the path hooks again — endless recursion). The
    # installed roots and the loaders are prepared in main().
    roots = _ROOTS_CACHE
    if not _DOC_DIR or not isinstance(path, str) or roots is None or _FRESH_DETAILS is None:
        raise ImportError
    try:
        n = os.path.normcase(os.path.abspath(path or "."))
    except Exception:
        raise ImportError
    root = os.path.normcase(_DOC_DIR)
    if not (n == root or n.startswith(root.rstrip("\\/") + os.sep)):
        raise ImportError
    if "site-packages" in n or "dist-packages" in n or any(
            n == r or n.startswith(r + os.sep) for r in roots):
        raise ImportError
    return _FileFinder(path, *_FRESH_DETAILS)


def _forget_finders(root):
    """Drop cached finders at or below `root`, so the hook above builds them."""
    if not root:
        return
    r = os.path.normcase(os.path.abspath(root)).rstrip("\\/")
    for key in list(sys.path_importer_cache):
        try:
            k = os.path.normcase(os.path.abspath(key or "."))
        except Exception:
            continue
        if k == r or k.startswith(r + os.sep):
            sys.path_importer_cache.pop(key, None)


def _enter_cwd(cwd):
    """chdir into the project folder AND put it first on sys.path, so
    `import helper` finds helper.py next to the document (Jupyter: the
    notebook's folder is on sys.path). If the previous cell os.chdir()'d
    somewhere, and the project folder did not change, go back THERE: in
    Jupyter a chdir persists to the next cell."""
    global _DOC_DIR, _USER_CWD
    if cwd:
        cwd = os.path.abspath(cwd)
        if _DOC_DIR != cwd:
            if _DOC_DIR in sys.path:
                sys.path.remove(_DOC_DIR)
            _DOC_DIR = cwd
            _USER_CWD = None
            _forget_finders(cwd)
        if not sys.path or sys.path[0] != cwd:
            if cwd in sys.path:
                sys.path.remove(cwd)
            sys.path.insert(0, cwd)
    target = _USER_CWD or cwd
    if target:
        try:
            os.chdir(target)
        except Exception:
            if cwd:
                try:
                    os.chdir(cwd)
                except Exception:
                    pass


# ---------------------------------------------------------------------------
# warm-up
# ---------------------------------------------------------------------------
# Never imported ahead of time: importing them DOES something.
_PREWARM_NEVER = frozenset({"antigravity", "this", "__hello__", "__phello__",
                            "idlelib", "turtledemo"})


def _prewarm(names):
    """Import the libraries a document's cells use, ahead of its compile.

    A first compile after opening Pyx spent most of its time importing: 6 s of
    a 10 s compile on a typical report went to scipy, matplotlib, IPython,
    pint and handcalcs, before a single cell had done any work. The app sends
    the document's imports here when the document is opened, so the modules
    are already in sys.modules when the compile runs its cells.

    The namespace is not touched: the cells still run their own `import`
    lines, now instantly, which keeps the incremental-run ledger exact — and
    a magic a library registers while being warmed up is NOT active until the
    document's own import runs (a cell missing `import handcalcs.render` must
    fail as it would in Jupyter). Only modules that belong to the Python
    installation are imported — never a module that sits next to the
    document, whose top-level code is the user's and must run when the
    user's cell says so."""
    import importlib.util
    roots = None
    done = {}
    active = set(_MAGICS_ACTIVE)
    sink = _CellIO()
    _STDOUT.point_to(sink)
    _STDERR.point_to(sink)
    try:
        for mod in names:
            if not isinstance(mod, str) or not re.fullmatch(r"[A-Za-z_]\w*(\.[A-Za-z_]\w*)*", mod):
                continue
            if mod.split(".")[0] in _PREWARM_NEVER:
                continue
            if mod in sys.modules:
                done[mod] = True
                continue
            try:
                spec = importlib.util.find_spec(mod.split(".")[0])
                origin = getattr(spec, "origin", None) if spec else None
                if origin in (None, "built-in", "frozen"):
                    ok = spec is not None
                else:
                    if roots is None:
                        roots = _installed_roots()
                    o = os.path.normcase(os.path.abspath(origin))
                    ok = any(o.startswith(r + os.sep) for r in roots)
                if not ok:
                    # Not installed at all (the app offers to install it), or a
                    # module of the project itself (left for the cell to import).
                    done[mod] = "no instalado en Python" if spec is None else "local"
                    continue
                # Through builtins.__import__, NOT importlib: the kernel's
                # import hook lives there, and it is what adapts IPython,
                # matplotlib and plotly the moment they load.
                with _USER_CODE:
                    __import__(mod)
                done[mod] = True
            except BaseException as ex:  # a failing import is the cell's to report
                if isinstance(ex, KeyboardInterrupt):
                    raise
                done[mod] = "%s: %s" % (type(ex).__name__, _safe_str(ex))
    finally:
        _sync_fd1()
        _STDOUT.point_to(_BG_OUT)
        _STDERR.point_to(_BG_ERR)
        _MAGICS_ACTIVE.clear()
        _MAGICS_ACTIVE.update(active)
    return done


