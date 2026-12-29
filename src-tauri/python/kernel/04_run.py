# ---------------------------------------------------------------------------
# running a cell
# ---------------------------------------------------------------------------
_ASYNC_LOOP = None
_EXEC_COUNT = 0
_UNDERS = ["", "", ""]  # what the kernel last put in _, __, ___
_OUT_KEEP = 50          # results kept in Out / _N (they hold references)


def _exec_code(co):
    """eval() a code object; a cell with top-level await is a coroutine and
    is run to completion on the session's event loop."""
    r = eval(co, NS, NS)
    if co.co_flags & 0x0080:  # inspect.CO_COROUTINE
        r = _event_loop().run_until_complete(r)
    return r


def _event_loop():
    """One event loop per session, also installed as the worker thread's
    current loop so `asyncio.get_event_loop()` works in a cell as it does in
    Jupyter (it raised "There is no current event loop in thread
    'Thread-1 (_worker)'")."""
    global _ASYNC_LOOP
    import asyncio
    if _ASYNC_LOOP is None or _ASYNC_LOOP.is_closed():
        _ASYNC_LOOP = asyncio.new_event_loop()
    asyncio.set_event_loop(_ASYNC_LOOP)
    return _ASYNC_LOOP


def _quiet(code):
    """IPython's semicolon rule: `x;` shows nothing."""
    try:
        toks = [t for t in tokenize.generate_tokens(io.StringIO(code).readline)
                if t.type not in (tokenize.NL, tokenize.NEWLINE, tokenize.COMMENT,
                                  tokenize.ENDMARKER, tokenize.INDENT, tokenize.DEDENT)]
    except Exception:
        return False
    return bool(toks) and toks[-1].type == tokenize.OP and toks[-1].string == ";"


def _clip_text(s, cap=200_000):
    if isinstance(s, str) and len(s) > cap:
        return s[:cap] + "\n… [salida truncada: %d caracteres en total]" % len(s)
    return s


def _clip_stream(s, cap=_STREAM_CAP):
    """Head and tail of a huge stdout/stderr, as Jupyter's rate limit would
    leave it: a 20 MB print loop must not become one 20 MB frame."""
    if len(s) <= cap:
        return s
    half = cap // 2
    return "%s\n… [%d caracteres omitidos] …\n%s" % (s[:half], len(s) - 2 * half, s[-half:])


def _record_input(raw):
    """In / _i / _ii / _iii / _iN, like IPython."""
    global _EXEC_COUNT
    if not raw.strip():
        return  # IPython does not count blank cells (the reset request)
    _EXEC_COUNT += 1
    n = _EXEC_COUNT
    In = NS.get("In")
    if not isinstance(In, list):
        In = NS["In"] = [""]
    while len(In) < n:
        In.append("")
    In.append(raw)
    NS["_iii"], NS["_ii"], NS["_i"] = NS.get("_ii", ""), NS.get("_i", ""), raw
    NS["_i%d" % n] = raw
    if n > _OUT_KEEP:
        NS.pop("_i%d" % (n - _OUT_KEEP), None)
    if _REAL is not None:
        try:
            _REAL.execution_count = n
        except Exception:
            pass


def _record_output(value):
    """Out / _ / __ / ___ / _N, like IPython's DisplayHook — which leaves
    `_` and friends alone once the user has bound one of them."""
    n = _EXEC_COUNT
    Out = NS.get("Out")
    if not isinstance(Out, dict):
        Out = NS["Out"] = {}
    Out[n] = value
    NS["_%d" % n] = value
    for k in [k for k in Out if k <= n - _OUT_KEEP]:
        Out.pop(k, None)
        NS.pop("_%d" % k, None)
    update = True
    for i, u in enumerate(("_", "__", "___")):
        if u in NS and NS[u] is not _UNDERS[i]:
            update = False
    _UNDERS[:] = [value, _UNDERS[0], _UNDERS[1]]
    if update:
        NS["_"], NS["__"], NS["___"] = _UNDERS


def _run(code):
    """Exec a block, echoing the last bare expression like a notebook cell.

    The cell's source is registered in ``linecache`` under a unique filename so
    ``inspect.getsource`` works for functions defined here (handcalcs etc.)."""
    global _cell_seq, _last_cell_file
    _cell_seq += 1
    filename = "<calc-cell-%d>" % _cell_seq
    _last_cell_file = filename
    _register_cell_source(filename, code)
    try:
        _CODE_HOME[filename] = os.getcwd()
    except OSError:
        pass

    # Re-apply the adaptations in case a library slipped in unpatched.
    _patch_mpl_show()
    _patch_plotly_show()
    _patch_mp_pickler()

    raw = code
    try:
        parsed = compile(code, filename, "exec", ast.PyCF_ONLY_AST | _FLAGS)
    except SyntaxError:
        # IPython syntax (%magic, %%magic, !cmd, x = !cmd, obj?) is only
        # looked at when the cell is not valid Python — plain cells never pay
        # for importing IPython. IPython's transform keeps line numbers.
        sh = _real_shell() if _IPY_SYNTAX.search(code) else None
        if sh is None:
            raise
        code = sh.transform_cell(code)
        parsed = compile(code, filename, "exec", ast.PyCF_ONLY_AST | _FLAGS)
    _record_input(raw)
    quiet = _quiet(code)
    _scan_for_patches(parsed)
    body = parsed.body
    result = None
    if body and isinstance(body[-1], ast.Expr):
        last = ast.Expression(body.pop().value)
        if body:
            _exec_code(compile(ast.Module(body, []), filename, "exec", _FLAGS))
        value = _exec_code(compile(last, filename, "eval", _FLAGS))
        if value is not None and not quiet:
            _record_output(value)
            # Route the bare last expression like Jupyter: richest MIME wins,
            # plain text only when nothing rich is available.
            r = _mime_route(value)
            if r is None:
                result = _clip_text(_text_of(value))
            elif r is not _HANDLED:
                DISPLAYS.append(_mark(r))
    else:
        _exec_code(compile(parsed, filename, "exec", _FLAGS))
    return {"result": result}


# ---------------------------------------------------------------------------
# library state the document changed that no reset can undo
# ---------------------------------------------------------------------------
# A reset puts back what the kernel knows how to put back (options, filters,
# rcParams, locale, seeds…). It cannot undo a MONKEYPATCH: `scipy.constants.g
# = 10`, `math.pi = 3.14`, `Fraction.__str__ = f` live in the library for the
# rest of the process. Delete that line, compile again, and the result still
# depended on it. For a calculation that is unacceptable, so the kernel
# notices such statements, and the next reset asks the app for a brand-new
# Python process — the only reset that is certainly complete.
_IMPORTED_NAMES = set()   # names bound by import statements since the reset
_TAINT = []               # what the document changed in a library

# What a reset DOES restore: assigning to these is not a monkeypatch.
_RESTORED_ATTRS = frozenset({"rcParams", "rc", "options", "environ"})
_RESTORED_ROOTS = {"sys": {"path", "modules", "stdout", "stderr"},
                   "warnings": {"filters", "showwarning", "formatwarning"},
                   "mpmath": {"dps", "prec", "pretty"}}


def _library_module(modname):
    """True for a module of the Python installation (or a built-in one) —
    never the document's own code, which a reset forgets anyway."""
    if not modname or modname == "__main__":
        return False
    mod = sys.modules.get(modname)
    if mod is None:
        return False
    f = getattr(mod, "__file__", None)
    if not f:
        return True  # built-in (math, sys…)
    try:
        nf = os.path.normcase(os.path.abspath(f))
    except Exception:
        return False
    return any(nf.startswith(r + os.sep) for r in _installed_roots())


def _owner_module(obj):
    if isinstance(obj, types.ModuleType):
        return obj.__name__
    if isinstance(obj, (type, types.FunctionType, types.BuiltinFunctionType)):
        return getattr(obj, "__module__", None)
    return getattr(type(obj), "__module__", None)


def _note_imports(tree):
    for node in ast.walk(tree):
        if isinstance(node, ast.Import):
            for a in node.names:
                _IMPORTED_NAMES.add(a.asname or a.name.split(".")[0])
        elif isinstance(node, ast.ImportFrom) and not node.level:
            for a in node.names:
                if a.name != "*":
                    _IMPORTED_NAMES.add(a.asname or a.name)


def _check_patch_target(t):
    chain = []
    while isinstance(t, (ast.Attribute, ast.Subscript)):
        if isinstance(t, ast.Attribute):
            chain.append(t.attr)
        t = t.value
    if not isinstance(t, ast.Name) or not chain or t.id not in _IMPORTED_NAMES:
        return
    chain.reverse()
    if _RESTORED_ATTRS.intersection(chain):
        return
    obj = NS.get(t.id)
    if obj is None:
        return
    owner = _owner_module(obj)
    top = (owner or "").split(".")[0]
    if top in _RESTORED_ROOTS and (chain[0] in _RESTORED_ROOTS[top]
                                   or chain[-1] in _RESTORED_ROOTS[top]):
        return  # sys.path = …, mpmath.mp.dps = … : put back by the reset
    if _library_module(owner):
        what = "%s.%s" % (t.id, ".".join(chain))
        if what not in _TAINT:
            _TAINT.append(what)


def _scan_for_patches(tree):
    """Record the cell's imports, and any assignment into a library object.
    Called BEFORE the code runs (a cell that fails half-way may already have
    patched) and resolved against the namespace as it is then — so the
    import in the same cell is looked up again after it ran."""
    try:
        _note_imports(tree)
        _PENDING_SCANS.append(tree)
    except Exception:
        pass


_PENDING_SCANS = []


def _resolve_patch_scans():
    """After a cell ran: check its assignments against what the names now
    are (an `import scipy.constants` in the same cell is bound by now)."""
    trees = _PENDING_SCANS[:]
    del _PENDING_SCANS[:]
    for tree in trees:
        try:
            for node in ast.walk(tree):
                targets = ()
                if isinstance(node, ast.Assign):
                    targets = node.targets
                elif isinstance(node, (ast.AugAssign, ast.AnnAssign)):
                    targets = (node.target,)
                elif isinstance(node, ast.Delete):
                    targets = node.targets
                elif (isinstance(node, ast.Call) and isinstance(node.func, ast.Name)
                      and node.func.id in ("setattr", "delattr") and node.args):
                    targets = (ast.Attribute(value=node.args[0], attr="?", ctx=ast.Store()),)
                for t in targets:
                    for tt in (t.elts if isinstance(t, (ast.Tuple, ast.List)) else (t,)):
                        _check_patch_target(tt)
        except Exception:
            pass



# ---------------------------------------------------------------------------
# \py{...} values
# ---------------------------------------------------------------------------
def _texesc_text(s):
    rep = {"\\": r"\textbackslash{}", "&": r"\&", "%": r"\%", "$": r"\$",
           "#": r"\#", "_": r"\_", "{": r"\{", "}": r"\}",
           "~": r"\textasciitilde{}", "^": r"\textasciicircum{}"}
    return "".join(rep.get(c, c) for c in s)


_DF_MAX_ROWS = 500


def _df_cell(v):
    """One cell of a typeset DataFrame: numbers under \\py{}'s strict rules
    (a missing value is an empty cell, not an error), anything else as text."""
    import math
    _np = sys.modules.get("numpy")
    if v is None:
        return ""
    if _np is not None and isinstance(v, _np.generic) and not isinstance(v, _np.floating):
        v = v.item()
    if (isinstance(v, float) or _np is not None and isinstance(v, _np.floating)) and (math.isnan(v) or math.isinf(v)):
        return "" if math.isnan(v) else ("\\ensuremath{\\infty}" if v > 0 else "\\ensuremath{-\\infty}")
    try:
        if v != v:  # pandas NA / NaT
            return ""
    except Exception:
        pass
    try:
        return _texesc_text(v) if isinstance(v, str) else _fmt(v)
    except (TypeError, ValueError):  # an array, say
        return _texesc_text(_safe_str(v))


def _plain_text(s):
    """Text of a table meant as text (no command, no math) is escaped; what
    holds LaTeX goes as written, but for a lone `%`, which would comment out
    the rest of its row."""
    if not isinstance(s, str):
        return s
    if "\\" in s or "$" in s:
        return s if "\n" in s else re.sub(r"(?<!\\)%", r"\\%", s)
    return re.sub(r"[&%#_]", r"\\\g<0>", s)


def _decimals(v, prec):
    """`v` with `prec` decimals; never "-0.00"."""
    s = "%.*f" % (prec, v)
    return s[1:] if s[0] == "-" and not s.strip("-0.") else s


def _tidy_columns(df):
    """Dates without a time read as dates, as pandas shows them, and float32
    as its own digits (0.1, not 0.10000000149)."""
    if not hasattr(df, "isetitem"):  # pandas < 1.5
        return df
    df = df.copy(deep=False)
    for i, c in enumerate(df.dtypes):
        col, kind = df.iloc[:, i], getattr(c, "kind", "")
        if kind == "M":
            days = col.dropna().dt
            if (days.normalize() == col.dropna()).all():
                df.isetitem(i, col.dt.strftime("%Y-%m-%d").astype(object))
        elif kind == "f" and c.itemsize < 8:
            df.isetitem(i, col.astype(str).astype(float))
    idx = df.index
    if getattr(getattr(idx, "dtype", None), "kind", "") == "M" and (idx.dropna().normalize() == idx.dropna()).all():
        df.index = idx.strftime("%Y-%m-%d").rename(idx.name)
    return df


def _df_tabular(obj, show_index=None, cell=None, text=_texesc_text):
    """A pandas DataFrame (or Series) as a tabular — what \\py{df} gives, like
    the table Jupyter shows under a cell. Numeric columns align right; the
    index is shown when it says something (not 0, 1, 2…)."""
    pd = sys.modules["pandas"]
    df = obj.to_frame() if isinstance(obj, pd.Series) else obj
    if len(df) > _DF_MAX_ROWS:
        raise ValueError(
            "la tabla tiene %d filas; muestra una parte, por ejemplo \\py{df.head(20)}, "
            "o usa \\py{tabletex(df)} si de verdad quieres todas" % len(df))
    idx = df.index
    if show_index is None:
        show_index = not (isinstance(idx, pd.RangeIndex) and idx.start == 0 and idx.step == 1 and idx.name is None)

    def head(c):
        return " / ".join(text(_safe_str(x)) for x in c) if isinstance(c, tuple) else text(_safe_str(c))

    cell = cell or _df_cell
    df = _tidy_columns(df)
    idx = df.index
    cols = list(df.columns)
    spec = []
    if show_index:
        spec.append("l")
    for c in cols:
        try:
            num = pd.api.types.is_numeric_dtype(df[c]) and not pd.api.types.is_bool_dtype(df[c])
        except Exception:
            num = False
        spec.append("r" if num else "l")
    header = ([head(idx.name) if idx.name is not None else ""] if show_index else []) + [head(c) for c in cols]
    lines = ["\\begin{tabular}{%s}" % "".join(spec), "\\hline", " & ".join(header) + " \\\\", "\\hline"]
    for i, row in enumerate(df.itertuples(index=False, name=None)):
        cells = ([head(idx[i])] if show_index else []) + [cell(v) for v in row]
        lines.append(" & ".join(cells) + " \\\\")
    lines += ["\\hline", "\\end{tabular}"]
    return "\n".join(lines)


def _fmt(value):
    """Format an evaluated \\py{} value for SAFE insertion into LaTeX.

    Engineering documents carry legal weight, so this is deliberately strict:
      * int / numpy int  -> exact digits, never ".0"
      * float / float64  -> FIXED-POINT, never scientific (``1.5e+05`` would be
                            wrong in the typeset document); 12 significant
                            figures so binary-float noise (0.1+0.2) disappears
                            — but never fake zeros in a big integer part;
                            trailing zeros trimmed. NaN / Inf RAISE so a non-
                            finite result can never reach the PDF.
      * float32/float16  -> their own shortest repr ("0.1", not 0.10000000149)
      * numpy array      -> RAISE (point the user to ``\\py{tex(arr)}``)
      * pint / sympy     -> typeset (``\\ensuremath{...}``)
      * str              -> the user's own LaTeX, as is — except a lone ``%``
      * anything else    -> its text, LaTeX-escaped
    A raised error is turned by the caller into a visible "[\\py{...}]" problem
    and substitutes "??", so a bad value never compiles silently.
    """
    import math
    # Read from sys.modules: a value can only BE a numpy type if the document
    # already imported numpy, so importing it here would only slow down every
    # \py{} in a session that never uses it.
    _np = sys.modules.get("numpy")
    if _np is not None:
        if isinstance(value, _np.ndarray) and value.ndim == 0:
            value = value[()]  # a 0-d array IS a scalar
        if isinstance(value, _np.ndarray):
            raise TypeError(
                "es un array NumPy de forma %s; usa \\py{tex(...)} para una "
                "matriz LaTeX (from pyx import tex)"
                % (getattr(value, "shape", "?"),)
            )
        if isinstance(value, _np.floating) and value.dtype.itemsize < 8:
            value = float(_np.format_float_positional(value, unique=True))
        elif isinstance(value, _np.generic):
            value = value.item()

    # pandas' "no value" markers are NaN by another name: a missing datum
    # must not reach the PDF as "<NA>" or "NaT" any more than NaN may.
    _pd = sys.modules.get("pandas")
    if _pd is not None and (value is _pd.NA or value is _pd.NaT):
        raise ValueError("el resultado es un dato ausente de pandas (%s)" % (value,))

    # pint Quantity: the magnitude under the same strict rules, plus units.
    _pint = sys.modules.get("pint")
    if _pint is not None:
        try:
            is_q = isinstance(value, _pint.Quantity)
        except Exception:
            is_q = False
        if is_q:
            m = value.magnitude
            if _np is not None and isinstance(m, _np.ndarray) and m.ndim:
                raise TypeError("es un Quantity con un array; usa \\py{tex(...)}")
            units = format(value.units, "~L")
            num = _fmt(m)
            # the number in the surrounding typography; the units always upright.
            # Between braces: a bare \fi swallows the space that follows \py{}.
            return ("{\\ifmmode %s\\,%s\\else %s\\,\\ensuremath{%s}\\fi}" % (num, units, num, units)) if units else num

    if isinstance(value, int):  # bool is an int subclass → str gives True/False
        return str(value)
    if isinstance(value, float):
        if math.isnan(value):
            raise ValueError("el resultado es NaN (no es un número)")
        if math.isinf(value):
            raise ValueError("el resultado es infinito (Inf)")
        from decimal import Decimal
        if value != 0 and (abs(value) < 1e-9 or abs(value) >= 1e21):
            # Fixed point stops being readable here (1e-300 was 300 digits
            # across the page): typeset powers of ten — never a bare "1e-300".
            m, e = ("%.12e" % value).split("e")
            if "." in m:
                m = m.rstrip("0").rstrip(".")
            # math typography inside $…$, the text's outside it
            ex = int(e)
            sup = ("\\textminus %d" % -ex) if ex < 0 else "%d" % ex
            return "{\\ifmmode %s\\times10^{%d}\\else %s\\texttimes10\\textsuperscript{%s}\\fi}" % (m, ex, m, sup)
        if abs(value) >= 1e12:
            # 12 significant digits would pad the integer part with FAKE
            # zeros (12345678901234.5 -> "12345678901200"): use the shortest
            # round-trip repr instead, which is exact.
            s = format(Decimal(repr(value)), "f")
        else:
            s = "%.12g" % value
            if "e" in s or "E" in s:  # expand scientific notation to plain digits
                s = format(Decimal(s), "f")
        if "." in s:
            s = s.rstrip("0").rstrip(".")
        return s if s and s != "-0" else "0"
    # decimal.Decimal: str() can be scientific ("1E+15") — same strict rules.
    import decimal
    if isinstance(value, decimal.Decimal):
        if value.is_nan():
            raise ValueError("el resultado es NaN (no es un número)")
        if value.is_infinite():
            raise ValueError("el resultado es infinito (Inf)")
        s = format(value, "f")
        if "." in s:
            s = s.rstrip("0").rstrip(".")
        return s if s and s != "-0" else "0"
    # sympy numbers follow the numeric rules (sp.Float(0.1) printed
    # "0.100000000000000"); other sympy objects are typeset, not str()'d
    # ("x**2 + 1", "sqrt(2)", "Matrix([[1, 2]])" are Python, not LaTeX).
    _sp = sys.modules.get("sympy")
    if _sp is not None:
        try:
            if isinstance(value, _sp.Basic):
                if value.is_Integer:
                    return str(int(value))
                if value.is_Float:
                    return _fmt(float(value))
                return "\\ensuremath{%s}" % _sp.latex(value)
            if isinstance(value, _sp.matrices.MatrixBase):
                return "\\ensuremath{%s}" % _sp.latex(value)
        except Exception:
            pass
    # A pandas table is typeset as a table, the way Jupyter shows it.
    _pd = sys.modules.get("pandas")
    if _pd is not None and isinstance(value, (_pd.DataFrame, _pd.Series)):
        return _df_tabular(value)
    if isinstance(value, str):
        # A str is the user's own LaTeX and goes in as is — except an
        # unescaped `%` on a one-line value: TeX would take it for a comment
        # and silently drop the rest of the SOURCE line that holds the \py{}.
        # f"{r:.1%}" is the everyday way to format a percentage.
        if "\n" not in value:
            value = re.sub(r"(?<!\\)%", r"\\%", value)
        return value
    # An object that knows its own LaTeX (forallpeople, astropy, IPython's
    # Math/Latex…): math is wrapped so it works inside a sentence.
    rl = _safe_attr(value, "_repr_latex_")
    if rl is not None:
        try:
            s = rl()
            if isinstance(s, tuple):
                s = s[0]
            if isinstance(s, str) and s.strip():
                s = s.strip()
                if s.startswith(("$", "\\[", "\\(")):
                    return "\\ensuremath{%s}" % _strip_math(s)
                return s
        except Exception:
            pass
    if type(value) in (list, tuple, dict, set, frozenset):
        return _fmt_items(value)
    # Anything else is str() of an arbitrary object: text, not LaTeX
    # ({'a': 1} lost its braces, Path('a_b.csv') broke the compile).
    s = _safe_str(value)
    if re.match(r"<.* at 0x[0-9A-Fa-f]+>$", s, re.S) or (s[:1] == "<" and callable(value)):
        raise TypeError("no es un valor que se pueda escribir: %s%s" % (
            s[:80], " (¿faltan los paréntesis?)" if callable(value) else ""))
    return _texesc_text(s)


def _fmt_items(value, depth=0):
    """A list, tuple, dict or set: its numbers under the same rules
    (0.30000000000000004 and np.float64(1.5) are Python's, not the reader's)."""
    def item(v):
        if type(v) in (list, tuple, dict, set, frozenset) and depth < 20:
            return _fmt_items(v, depth + 1)
        if isinstance(v, str) or v is None or isinstance(v, (bytes, type)):
            return _texesc_text(repr(v))
        try:
            return _fmt(v)
        except TypeError:  # an array, a function: as Python shows it
            return _texesc_text(_safe_str(v))
    if not value:
        return _texesc_text(_safe_str(value))
    if isinstance(value, dict):
        return "\\{%s\\}" % ", ".join("%s: %s" % (item(k), item(v)) for k, v in value.items())
    body = ", ".join(item(v) for v in value)
    if isinstance(value, list):
        return "[%s]" % body
    if isinstance(value, tuple):
        return "(%s%s)" % (body, "," if len(value) == 1 else "")
    return "\\{%s\\}" % body


# The editor's live preview evaluates \py{} expressions every half second,
# between compiles. An expression with a side effect — \py{lst.pop()},
# \py{next(it)}, \py{rng.random()} — would then change the namespace the NEXT
# compile builds on, and the values drift from compile to compile. The preview
# leaves those to the compile.
_PREVIEW_UNSAFE = frozenset({
    "pop", "popitem", "popleft", "append", "appendleft", "extend", "insert",
    "remove", "clear", "update", "setdefault", "add", "discard", "send",
    "throw", "close", "write", "writelines", "seed", "shuffle", "permutation",
    "random", "randint", "rand", "randn", "randrange", "choice", "choices",
    "sample", "uniform", "normal", "integers", "rvs", "next", "exec", "eval",
    "compile", "open", "input", "print", "__import__", "setattr", "delattr",
    "exit", "quit", "sort", "reverse", "fill", "resize", "put", "itemset",
    "to_csv", "to_excel", "to_pickle", "savefig", "set_option", "sleep",
    "system", "unlink", "rmdir", "mkdir", "makedirs", "rename", "replace_inplace",
    "run", "call", "Popen", "iloc_set", "__setitem__", "__delitem__",
})


# Of those, what leaves the document's values as they were.
_PREVIEW_HARMLESS = frozenset({"open", "print", "input", "compile", "to_csv", "to_excel",
                               "to_pickle", "savefig", "sleep", "mkdir", "makedirs", "rename",
                               "unlink", "rmdir", "system", "run", "call", "Popen", "eval", "close"})


def _preview_safe(expr, allowed=frozenset()):
    try:
        tree = ast.parse(expr.strip(), mode="eval")
    except SyntaxError:
        return True  # eval reports it
    for node in ast.walk(tree):
        if isinstance(node, (ast.NamedExpr, ast.Await, ast.Yield, ast.YieldFrom)):
            return False
        if isinstance(node, ast.Call):
            f = node.func
            chain = []
            while isinstance(f, ast.Attribute):
                chain.append(f.attr)
                f = f.value
            if isinstance(f, ast.Name):
                chain.append(f.id)
            elif not chain:
                return False  # (lambda: ...)(), f()() — cannot tell
            if chain[0] in _PREVIEW_UNSAFE - allowed or any(
                    p in ("random", "rng") for p in chain):
                return False
    return True


