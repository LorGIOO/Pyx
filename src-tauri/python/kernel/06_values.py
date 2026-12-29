# ---------------------------------------------------------------------------
# requests
# ---------------------------------------------------------------------------
def _reset_session(cwd):
    """A fresh session: namespace, process state, the project's own modules,
    library settings, the IPython shell's state. The kernel's own protocol
    (display, get_ipython, the `pyx` module) lives in builtins and
    sys.modules, so a cell after a reset starts exactly as empty as the first
    cell of a fresh Jupyter session."""
    global _EXEC_COUNT, _USER_CWD
    roots = [cwd, _DOC_DIR]
    if _PROC0 is not None:
        roots += [p for p in sys.path if isinstance(p, str) and p not in _PROC0["path"]]
    try:
        _purge_user_modules(roots)
    except Exception:
        pass
    try:
        _restore_process_state()
    except Exception:
        pass
    _EXEC_COUNT = 0
    _USER_CWD = None
    _IMPORTED_NAMES.clear()
    _UNDERS[:] = ["", "", ""]
    _MAGICS_ACTIVE.clear()
    _LAST_SHOWN[0] = None
    _forget_facts()
    NS.clear()
    # What linked files and cells gave each name at their place belongs to
    # the session that is ending.
    _SCOPES.clear()
    _NB_NS.clear()
    _init_user_ns()
    if _REAL is not None:
        try:
            _REAL.reset(new_session=True)
            _REAL.events.callbacks.clear()
            _REAL.events.callbacks.update(
                {k: list(v) for k, v in (_REAL_EVENTS0 or {}).items()})
            _REAL.extension_manager.loaded.clear()
        except Exception:
            pass
        _init_user_ns()
        _UNDERS[:] = [NS.get("_", ""), NS.get("__", ""), NS.get("___", "")]
    _reset_library_state()


# `\py{x #@s3}`: the compile marks an expression whose names must be read
# where it stands in the document — x defined by two linked files (or cells)
# and this \py{} between them. `scopes` says, for each mark, which file or
# cell gave each name its value there (_SCOPES).
_SCOPE_TAG = re.compile(r"\s?#@(s\d+)")


def _scoped(expr, scopes):
    """(code, globals) to evaluate `expr` with: NS, or NS with the names its
    mark reads from the file or cell above the \\py{}, and Pyx's helpers
    (`tex`, `texesc`…) when the expression uses one the document has not
    defined — a document that takes its values from a notebook has no cell
    to `from pyx import tex` in."""
    m = _SCOPE_TAG.search(expr)
    code = _SCOPE_TAG.sub("", expr) if m else expr
    over = {}
    if m:
        for name, k in ((scopes or {}).get(m.group(1)) or {}).items():
            sc = _SCOPES.get(k)
            if sc is not None and name in sc:
                over[name] = sc[name]
    helpers = _pyx_helpers_for(code)
    for name, fn in helpers.items():
        if name not in NS and name not in over:
            over[name] = fn
    if not over:
        return code, NS
    g = dict(NS)
    g.update(over)
    return code, g


_PYX_HELPER_NAMES = ("tex", "texesc", "tabletex", "figtex", "figure")


def _pyx_helpers_for(code):
    if not any(h in code for h in _PYX_HELPER_NAMES):
        return {}
    mod = sys.modules.get("pyx")
    if mod is None:
        try:
            mod = _build_pyx_module()
            sys.modules["pyx"] = mod
        except Exception:
            return {}
    return {n: getattr(mod, n) for n in _PYX_HELPER_NAMES if n in code and hasattr(mod, n)}


# What one \py{} may put into the document. Beyond this, the engine runs out
# of memory ("TeX capacity exceeded") and the WHOLE rest of the document is
# lost with it — a 99 054-row to_csv() did exactly that. Said clearly, on that
# \py{} alone, instead.
_PY_MAX_LINES = 5000
_PY_MAX_CHARS = 2_000_000


def _check_size(value):
    if isinstance(value, str):
        lines = value.count("\n") + 1
        if lines > _PY_MAX_LINES or len(value) > _PY_MAX_CHARS:
            raise ValueError(
                "el resultado tiene %s líneas (%s caracteres): LaTeX no puede componer tanto "
                "y perdería el resto del documento. Muestra una parte, por ejemplo con .head(20)"
                % (format(lines, ",").replace(",", " "), format(len(value), ",").replace(",", " ")))
    return value


def _linked_dirs():
    """Folders of the linked notebooks and scripts (their own namespaces)."""
    out = []
    for key in list(_NB_NS) + list(_NB_STAGE):
        d = os.path.dirname(key)
        if d and d not in out and os.path.isdir(d):
            out.append(d)
    return out


def _eval_one(code, g):
    # A function the expression calls reads the namespace itself, not `g`:
    # while it runs, the names marked with another value hold it there too.
    was = {n: NS.get(n, _eval_one) for n, v in g.items() if NS.get(n, _eval_one) is not v} if g is not NS else {}
    NS.update((n, g[n]) for n in was)
    try:
        with _USER_CODE:
            return _check_size(_fmt(eval(code, g, g)))
    finally:
        for n, v in was.items():
            if v is _eval_one:
                NS.pop(n, None)
            else:
                NS[n] = v


def _evals(req):
    """\\py{...} values. One bad expression never costs the others — not even
    a SystemExit or an exception whose message cannot be printed."""
    results = {}
    impure = False
    scopes = req.get("scopes") or {}
    pure = bool(req.get("pure"))
    interrupted = False
    sink = _CellIO()
    _STDOUT.point_to(sink)
    _STDERR.point_to(sink)
    try:
        for expr in req.get("evals") or []:
            if interrupted:
                results[expr] = {"ok": False, "value": "KeyboardInterrupt: interrumpido"}
                continue
            if pure and not _preview_safe(expr):
                results[expr] = {"ok": False, "skipped": True,
                                 "value": "se calcula al compilar (la expresión modifica datos)"}
                continue
            impure = impure or not _preview_safe(expr, _PREVIEW_HARMLESS)
            try:
                code, g = _scoped(expr, scopes)
                try:
                    value = _eval_one(code, g)
                except FileNotFoundError:
                    # A function of a linked notebook that opens a file by a
                    # relative path ("Datos.csv") ran from the DOCUMENT's
                    # folder; in Jupyter it runs from the notebook's. What
                    # goes through open() already found it there (_home_path)
                    # without running anything twice; this is for the readers
                    # that do not (pyarrow, h5py): try there, as it would.
                    value = None
                    here = os.getcwd()
                    for d in _linked_dirs():
                        try:
                            os.chdir(d)
                            value = _eval_one(code, g)
                            break
                        except FileNotFoundError:
                            continue
                        finally:
                            os.chdir(here)
                    if value is None:
                        raise
                results[expr] = {"ok": True, "value": value}
            except KeyboardInterrupt:
                interrupted = True
                results[expr] = {"ok": False, "value": "KeyboardInterrupt: interrumpido"}
            except BaseException as ex:
                results[expr] = {"ok": False, "value": "%s: %s" % (type(ex).__name__, _safe_str(ex))}
    finally:
        _STDOUT.point_to(_BG_OUT)
        _STDERR.point_to(_BG_ERR)
    # impure: evaluating them again would give something else.
    return {"evals": results, "impure": impure}


def _lint(cells):
    """Static syntax check (editor squiggles, VSCode-style): compile each
    cell's code WITHOUT running it and report every syntax error with
    line/column."""
    found = []
    for i, code in enumerate(cells or []):
        try:
            _lint_compile(code)
        except SyntaxError as e:
            found.append({
                "cell": i,
                "line": e.lineno or 1,
                "col": e.offset or 1,
                "msg": e.msg or "error de sintaxis",
            })
        except Exception:
            pass
    return found


# ---------------------------------------------------------------------------
# dependency graph support (js/editor/dep-plan.js)
# ---------------------------------------------------------------------------
# The app re-runs only the cells a change reaches. Two facts only the kernel
# has make that sharper:
#   * which names hold IMMUTABLE values: an int handed to a function cannot be
#     modified by it, so that call does not make the cell a writer of the int;
#   * which names a cell left with the SAME value ("early cutoff"): re-running
#     `g = 9.81` gives 9.81 again, and nothing that reads g has to run.
#   * what the objects are: which names share one (`m = lst`: appending to m
#     changes lst), which change by being read (an iterator, a function that
#     keeps a list between calls) and which package they come from.
# All of it since the reset: a name that was once a list may have been
# modified while it was one.
_IMMUTABLE_TYPES = (int, float, complex, bool, str, bytes, type(None), range,
                    type(Ellipsis))
_WERE_MUTABLE = set()
_SHARED = set()   # frozensets of names that held the same object
_LIVE = set()
_TYPES = {}       # name -> packages of the objects it held


def _function_state(f):
    """The values a function carries with it from call to call."""
    if isinstance(f, (types.MethodType, types.BuiltinFunctionType)):
        s = f.__self__
        return () if s is None or isinstance(s, types.ModuleType) else (s,)
    cells = []
    for c in f.__closure__ or ():
        try:
            cells.append(c.cell_contents)
        except ValueError:
            pass  # not assigned yet
    return (*cells, *(f.__defaults__ or ()), *(f.__kwdefaults__ or {}).values(),
            *f.__dict__.values())


_FUNCTIONS = (types.FunctionType, types.BuiltinFunctionType, types.MethodType)


def _is_immutable(v, depth=0):
    if isinstance(v, _IMMUTABLE_TYPES):
        return True
    if isinstance(v, _FUNCTIONS):
        return depth < 3 and all(_is_immutable(x, depth + 1) for x in _function_state(v))
    if isinstance(v, (tuple, frozenset)):
        return depth < 3 and len(v) <= 64 and all(_is_immutable(x, depth + 1) for x in v)
    t = type(v)
    mod = getattr(t, "__module__", "") or ""
    name = t.__name__
    np_mod = sys.modules.get("numpy")
    if np_mod is not None and isinstance(v, np_mod.generic):
        return True  # numpy scalars (np.float64…), not arrays
    if mod.startswith("sympy"):
        return not hasattr(v, "__setitem__")  # expressions are immutable; matrices are not
    if mod in ("fractions", "decimal", "datetime") or name in ("Fraction", "Decimal"):
        return True
    return False


def _immutable_names():
    out = []
    try:
        for k, v in list(NS.items()):
            if k.startswith("_") or isinstance(v, types.ModuleType):
                continue
            try:
                if not _is_immutable(v):
                    _WERE_MUTABLE.add(k)
                elif k not in _WERE_MUTABLE:
                    out.append(k)
            except Exception:
                pass
            if len(out) >= 5000:
                break
    except Exception:
        pass
    return out


_FACT_NODES = 5000  # values looked at per name, at most
_FACT_ITEMS = 500   # and per container


def _parts(root):
    """The modifiable objects reachable from a value: (ids, ids of those only a
    library's object points to, their packages).
    Bounded. A library's object is looked at from outside, plus what its own
    attributes point to (an Axes and its Figure): two pandas tables or two
    pint quantities do not change each other."""
    from itertools import islice
    np_mod = sys.modules.get("numpy")
    ndarray = np_mod.ndarray if np_mod is not None else ()
    ids, inside, tops, seen, looked = set(), set(), set(), set(), 0
    todo = [(root, False)]
    while todo and looked < _FACT_NODES:
        looked += 1
        v, inner = todo.pop()
        if id(v) in seen or isinstance(v, types.ModuleType) or _is_immutable(v):
            continue
        seen.add(id(v))
        t = type(v)
        kids, lib = (), inner
        if isinstance(v, _FUNCTIONS):
            kids = _function_state(v)
        elif isinstance(v, dict):
            kids = islice(v.values(), _FACT_ITEMS)
        elif isinstance(v, (list, tuple, set, frozenset)) or t.__name__ == "deque":
            kids = islice(v, _FACT_ITEMS)
        elif isinstance(v, ndarray):
            while isinstance(v.base, ndarray):
                v = v.base  # a view modifies the array it looks at
            if v.base is not None:
                (inside if inner else ids).add(id(v.base))
            if v.dtype.hasobject:
                kids = islice(v.flat, _FACT_ITEMS)
        elif isinstance(v, type):
            if _library_module(v.__module__):
                continue
            kids = [x for x in vars(v).values() if not isinstance(x, _FUNCTIONS)]
        else:
            top = (t.__module__ or "").split(".")[0]
            own = not _library_module(t.__module__)
            if top != "builtins" and not inner:
                tops.add(top)
            if own:
                kids = [t]  # what the class itself holds is every instance's
            lib = lib or not own
            if (own or not inner) and top not in _LEAF_LIBS:
                kids = [*kids, *getattr(v, "__dict__", {}).values()]
                if own:
                    kids += [getattr(v, s, None) for c in t.__mro__
                             for s in ((c.__dict__.get("__slots__") or ()) if not isinstance(
                                 c.__dict__.get("__slots__"), str) else (c.__dict__["__slots__"],))]
            elif top == "pandas" and not _PANDAS_COPIES():
                kids = getattr(getattr(v, "_mgr", None), "arrays", ())
        if not isinstance(v, (tuple, frozenset)):
            (inside if inner else ids).add(id(v))
        todo.extend((k, lib) for k in kids)
    return ids, inside, tops


# Their objects are looked at from outside only.
_LEAF_LIBS = frozenset({"pandas", "sympy", "pint", "forallpeople", "polars", "pyarrow",
                        "_io", "logging", "threading", "_thread", "weakref"})


def _PANDAS_COPIES():
    """pandas 3: a column taken from a table is a copy as soon as it changes."""
    try:
        return int(sys.modules["pandas"].__version__.split(".")[0]) >= 3
    except Exception:
        return False


_SHELL_NAMES = frozenset({"In", "Out", "exit", "quit", "get_ipython", "display", "open"})  # IPython's own


def _object_facts():
    owners, inner_owners = {}, {}
    for k, v in list(NS.items()):
        if k.startswith("_") or k in _SHELL_NAMES or isinstance(v, types.ModuleType):
            continue
        try:
            if _is_immutable(v):
                continue
            ids, inside, tops = _parts(v)
            if (isinstance(v, _FUNCTIONS) or hasattr(type(v), "__next__")
                    or (hasattr(type(v), "__call__") and not isinstance(v, type)
                        and not _library_module(type(v).__module__))):
                _LIVE.add(k)
            if tops:
                _TYPES[k] = sorted(tops.union(_TYPES.get(k, ())))
        except Exception:
            continue
        for i in ids:
            owners.setdefault(i, []).append(k)
        for i in inside:
            inner_owners.setdefault(i, []).append(k)
    # What only libraries point to (a default they all share) is theirs.
    for i, names in owners.items():
        names += inner_owners.get(i, ())
    _SHARED.update(frozenset(names) for names in owners.values() if len(set(names)) > 1)
    return {"aliases": [sorted(g) for g in _SHARED], "live": sorted(_LIVE), "types": _TYPES}


def _forget_facts():
    for s in (_WERE_MUTABLE, _SHARED, _LIVE, _TYPES):
        s.clear()


def _same_value(a, b):
    """True when a name still holds what it held: the same immutable object,
    or an equal immutable of the same type. A mutable object, even the very
    same one, may have been modified in place — never 'the same'."""
    try:
        if isinstance(a, types.ModuleType):
            # `import numpy as np` again hands back the one module object: the
            # same module is the same value (what the document does to a
            # library is caught separately, see _TAINT).
            return a is b
        if not _is_immutable(a):
            return False
        if a is b:
            return True
        if type(a) is not type(b) or not _is_immutable(b):
            return False
        if isinstance(a, types.FunctionType):
            # Re-running an unchanged `def` makes a new function that does the
            # same thing: same code, same immutable defaults, no closure.
            return (a.__code__ == b.__code__ and a.__closure__ is None and b.__closure__ is None
                    and a.__globals__ is b.__globals__
                    and _is_immutable(a.__defaults__) and a.__defaults__ == b.__defaults__
                    and not a.__kwdefaults__ and not b.__kwdefaults__
                    and not getattr(a, "__dict__", None) and not getattr(b, "__dict__", None))
        eq = a == b
        # numpy answers with its own bool type; anything else (an array) is "no".
        return eq is True or (type(eq).__name__ == "bool_" and bool(eq))
    except Exception:
        return False


def _star_names(mods):
    """What `from <mod> import *` binds, per module: its __all__, or else its
    public names — Python's own rule. Only for installed libraries: their
    names are fixed, while a module of the project changes as it is edited
    (None: the app keeps treating that cell as unanalyzable). The module is
    imported if needed, as the cell itself would."""
    import importlib
    out = {}
    sink = _CellIO()
    _STDOUT.point_to(sink)
    _STDERR.point_to(sink)
    try:
        for name in mods or []:
            if not isinstance(name, str) or not name or name.startswith("."):
                continue
            try:
                with _USER_CODE:
                    mod = sys.modules.get(name) or importlib.import_module(name)
                if not _library_module(name):
                    out[name] = None
                    continue
                exported = getattr(mod, "__all__", None)
                if exported is not None:
                    names = [n for n in exported if isinstance(n, str)]
                else:
                    names = [n for n in vars(mod) if not n.startswith("_")]
                out[name] = names
            except BaseException:
                out[name] = None
    finally:
        _STDOUT.point_to(_BG_OUT)
        _STDERR.point_to(_BG_ERR)
    return out


