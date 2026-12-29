# ---------------------------------------------------------------------------
# completion (jedi, like IPython and JupyterLab)
# ---------------------------------------------------------------------------
# jedi.Interpreter completes against the LIVE namespace: `df.` lists the
# columns' methods of the DataFrame the document built, `np.linalg.` the real
# submodule, a string being typed in `read_csv("…` the files of the project.
# Without jedi, a plain fallback lists names and attributes (no code runs:
# attributes are looked up on objects that already exist).
_COMPLETE_MAX = 300
_JEDI_TYPES = {"module": "namespace", "class": "class", "function": "function",
               "instance": "variable", "statement": "variable", "param": "variable",
               "keyword": "keyword", "property": "property", "path": "text"}


def _complete(req):
    code = req.get("complete") or ""
    line = int(req.get("line") or 1)
    col = int(req.get("col") or 0)
    sink = _CellIO()
    _STDOUT.point_to(sink)
    _STDERR.point_to(sink)
    try:
        try:
            import jedi  # noqa: F401
        except Exception:
            return {"engine": "basic", "items": _complete_basic(code, line, col)}
        try:
            with _USER_CODE:
                script = jedi.Interpreter(code, [NS])
                comps = script.complete(line, col)
        except Exception:
            return {"engine": "basic", "items": _complete_basic(code, line, col)}
        items = []
        for c in comps[:_COMPLETE_MAX]:
            try:
                items.append({"name": c.name, "type": _JEDI_TYPES.get(c.type, "variable"),
                              "complete": c.complete, "module": c.module_name or ""})
            except Exception:
                continue
        return {"engine": "jedi", "items": items}
    finally:
        _STDOUT.point_to(_BG_OUT)
        _STDERR.point_to(_BG_ERR)


def _complete_basic(code, line, col):
    lines = code.split("\n")
    text = lines[line - 1][:col] if 0 < line <= len(lines) else ""
    m = re.search(r"([A-Za-z_][\w.]*)$", text)
    if not m:
        return []
    expr = m.group(1)
    parts = expr.split(".")
    prefix = parts[-1]
    out = []
    if len(parts) == 1:
        import builtins
        import keyword
        names = set(NS) | set(dir(builtins)) | set(keyword.kwlist)
        for n in sorted(names):
            if n.startswith(prefix) and not n.startswith("__"):
                v = NS.get(n, getattr(builtins, n, None))
                kind = ("keyword" if keyword.iskeyword(n) else "namespace" if isinstance(v, types.ModuleType)
                        else "class" if isinstance(v, type) else "function" if callable(v) else "variable")
                out.append({"name": n, "type": kind, "complete": n[len(prefix):], "module": ""})
        return out[:_COMPLETE_MAX]
    obj = NS.get(parts[0])
    if obj is None:
        return []
    try:
        for p in parts[1:-1]:
            obj = getattr(obj, p)
        names = dir(obj)
    except Exception:
        return []
    for n in names:
        if n.startswith(prefix) and (prefix.startswith("_") or not n.startswith("_")):
            try:
                v = getattr(obj, n)
                kind = ("namespace" if isinstance(v, types.ModuleType) else "class" if isinstance(v, type)
                        else "function" if callable(v) else "property")
            except Exception:
                kind = "property"
            out.append({"name": n, "type": kind, "complete": n[len(prefix):], "module": ""})
    return out[:_COMPLETE_MAX]


def _inspect(req):
    """Signature and documentation of what is at the cursor (Mayús+Tab in
    Jupyter): jedi when available, otherwise inspect on the live object."""
    code = req.get("inspect") or ""
    line = int(req.get("line") or 1)
    col = int(req.get("col") or 0)
    sink = _CellIO()
    _STDOUT.point_to(sink)
    _STDERR.point_to(sink)
    try:
        try:
            import jedi
            with _USER_CODE:
                script = jedi.Interpreter(code, [NS])
                sigs = script.get_signatures(line, col)
                if sigs:
                    s = sigs[0]
                    return {"name": s.name, "signature": s.to_string(), "doc": _clip_text(s.docstring(raw=True) or "", 4000),
                            "param": s.index}
                names = script.infer(line, col) or script.help(line, col)
                if names:
                    d = names[0]
                    return {"name": d.name, "signature": "", "doc": _clip_text(d.docstring() or "", 4000), "param": None}
        except ImportError:
            pass
        except Exception:
            return {}
        lines = code.split("\n")
        text = lines[line - 1][:col] if 0 < line <= len(lines) else ""
        m = re.search(r"([A-Za-z_][\w.]*)\(?[^()]*$", text)
        if not m:
            return {}
        obj = NS.get(m.group(1).split(".")[0])
        try:
            for p in m.group(1).split(".")[1:]:
                obj = getattr(obj, p)
        except Exception:
            return {}
        if obj is None:
            return {}
        import inspect as _insp
        try:
            sig = str(_insp.signature(obj))
        except Exception:
            sig = ""
        return {"name": m.group(1), "signature": m.group(1).split(".")[-1] + sig,
                "doc": _clip_text(_insp.getdoc(obj) or "", 4000), "param": None}
    finally:
        _STDOUT.point_to(_BG_OUT)
        _STDERR.point_to(_BG_ERR)


# ---------------------------------------------------------------------------
# macros (TeXstudio's macros, in Python)
# ---------------------------------------------------------------------------
def _macro(req):
    """Run one of the user's macros: Python that reads the editor's selection
    and puts a result in its place. It runs in a namespace of its own — the
    document's variables are readable as `variables`, never replaced."""
    code = req.get("macro") or ""
    env = {
        "__name__": "__pyx_macro__",
        "seleccion": req.get("selection") or "",
        "texto": req.get("document") or "",
        "linea": int(req.get("line") or 1),
        "resultado": None,
        "variables": NS,
    }
    out = _CellIO()
    _STDOUT.point_to(out)
    _STDERR.point_to(out)
    try:
        with _USER_CODE:
            exec(compile(code, "<macro>", "exec"), env)
    except BaseException as e:
        return {"error": "%s: %s" % (type(e).__name__, _safe_str(e)), "stdout": _clip_text(out.getvalue(), 20000)}
    finally:
        _STDOUT.point_to(_BG_OUT)
        _STDERR.point_to(_BG_ERR)
    res = env.get("resultado")
    return {"result": None if res is None else _safe_str(res), "stdout": _clip_text(out.getvalue(), 20000)}


def _run_request(req):
    """Execute one cell and collect everything it produced."""
    global _USER_CWD
    DISPLAYS.clear()
    _EMITTED_FIGS.clear()
    _LAST_SHOWN[0] = None
    _install_kernel_builtins()
    out, err = _CellIO(), _CellIO()
    _STDOUT.point_to(out)
    _STDERR.point_to(err)
    sys.stdout, sys.stderr = _STDOUT, _STDERR
    if _ASYNC_LOOP is not None:
        try:
            sys.modules["asyncio"].set_event_loop(_ASYNC_LOOP)
        except Exception:
            pass
    code = req.get("code", "")
    ok, result, render_latex, error = True, None, None, None
    # The values of the names the app asked about, before the cell runs.
    watch = [n for n in (req.get("watch") or []) if isinstance(n, str)]
    before = {n: NS[n] for n in watch if n in NS}
    info = _exec_info(code)
    exc_obj = None
    _READS.clear()
    _READS_ON[0] = bool(code.strip())
    try:
        with _USER_CODE:
            _trigger("pre_execute")
            _trigger("pre_run_cell", info)
            magic = _detect_magic(code)
            if magic is not None:
                render_latex = _render_handcalcs(magic)
                # Show the calculation in the cell output too (KaTeX), so
                # handcalcs is usable without a LaTeX document; with one, it
                # ALSO compiles into the PDF.
                if render_latex:
                    DISPLAYS.append(_latex_display(render_latex))
                    # Jupyter parity: %%tex ALSO prints the raw LaTeX source
                    # so it can be copied straight into a document.
                    if magic.get("kind") == "tex":
                        print(render_latex)
            else:
                result = _run(code).get("result")
    except BaseException as exc:
        ok = False
        exc_obj = exc
        try:
            # The editor renders `error` as a colored, clickable traceback —
            # writing the plain text to stderr too would just duplicate it.
            _text, error = _format_cell_tb(exc)
            if isinstance(exc, KeyboardInterrupt):
                # A user interrupt is not a defect: say what happened, and say
                # that the session survived it.
                error["msg"] = ("ejecución interrumpida. Las variables "
                                "calculadas hasta aquí siguen en memoria.")
        except Exception:
            err.write(traceback.format_exc())
    finally:
        _READS_ON[0] = False
        _resolve_patch_scans()
        try:
            _trigger("post_execute")
            _trigger("post_run_cell", _exec_result(info, exc_obj))
        except BaseException:
            pass
        _sync_fd1()  # fd-level output of this cell lands in THIS cell
        _STDOUT.point_to(_BG_OUT)
        _STDERR.point_to(_BG_ERR)
        sys.stdout, sys.stderr = _STDOUT, _STDERR
    # A chdir done by the cell (os.chdir, %cd) persists, as in Jupyter.
    try:
        here = os.getcwd()
        _USER_CWD = here if (_DOC_DIR and os.path.normcase(here)
                             != os.path.normcase(_DOC_DIR)) else None
    except Exception:
        pass

    try:
        with _USER_CODE:  # saving a huge figure can take a while: stoppable
            images = _capture_images()
    except KeyboardInterrupt:
        images = []
    # Surface anything background threads printed since the last cell (their
    # sys.stdout/sys.stderr idle on the absorbing buffers, never the pipe).
    bg_out = _drain(_BG_OUT)
    bg_err = _drain(_BG_ERR)
    if bg_out:
        for d in DISPLAYS:
            if isinstance(d.get("at"), int):
                d["at"] += len(bg_out)
    return {
        "id": req.get("id"),
        "ok": ok,
        "stdout": _clip_stream(bg_out + out.getvalue()),
        "stderr": _clip_stream(bg_err + err.getvalue()),
        "result": result,
        "error": error,  # {type, msg, line} — line is 1-based within the cell
        "displays": list(DISPLAYS),
        "render": render_latex,
        "images": images,
        # Data files the cell read: [path, mtime ms, size] (see _pyx_open).
        "reads": [[p, m, s] for p, (m, s) in list(_READS.items())[:_READS_MAX]],
        # Watched names the cell left exactly as they were (early cutoff).
        "unchanged": [n for n in watch if n in before and n in NS and _same_value(before[n], NS[n])],
        "immutable": _immutable_names() if req.get("watch") is not None else None,
        "facts": _object_facts() if req.get("watch") is not None else None,
    }


