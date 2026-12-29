def _nb_write_meta(d, meta):
    import json as _json
    tmp = os.path.join(d, "meta.json.tmp")
    with open(tmp, "w", encoding="utf-8") as fh:
        _json.dump(meta, fh)
    os.replace(tmp, os.path.join(d, "meta.json"))


def _nb_stage_of(meta):
    """What a snapshot on disk stages: its values, where they came from, the
    Python that wrote them and (Jupyter's) the kernel run they were copied at."""
    return {"source": meta.get("source") or "pyx", "label": meta.get("label") or "",
            "when": meta.get("when") or 0, "items": meta.get("items") or {}, "snapshot": True,
            "python": meta.get("python") or "", "codeHash": meta.get("codeHash"),
            "takenHash": meta.get("takenHash"), "run": meta.get("run") or "",
            "taken": meta.get("taken") or []}


def _nb_stage_from_disk(nb):
    """The notebook's snapshot as a stage, or None (none, or an older format)."""
    import json as _json
    try:
        with open(os.path.join(_nb_dir(nb), "meta.json"), encoding="utf-8") as fh:
            meta = _json.load(fh)
    except Exception:
        return None
    if not isinstance(meta, dict) or (meta.get("v") or 1) < _NB_FORMAT:
        return None
    return _nb_stage_of(meta)


def _nb_jupyter_meta(nb, st):
    return {"v": _NB_FORMAT, "notebook": nb, "codeHash": st.get("codeHash"), "takenHash": st.get("takenHash"),
            "source": "jupyter", "label": st.get("label") or "", "when": st.get("when") or time.time(),
            "python": st.get("python") or "", "run": st.get("run") or "", "taken": sorted(st.get("taken") or []),
            "items": st["items"]}


def _nb_tidy(d, keep):
    """Remove the snapshot's value files no item points to any more."""
    try:
        for f in os.listdir(d):
            p = os.path.join(d, f)
            if f.endswith(".pkl") and p not in keep:
                try:
                    os.remove(p)
                except OSError:
                    pass
    except OSError:
        pass


def _nb_fetch(req):
    """The values `names` of notebook `notebook`, from its live Jupyter
    kernel, or else from its snapshot when that was taken from the same code
    (`codeHash`). Staged here for _nb_apply; nothing enters the namespace."""
    import json as _json
    nb = req.get("notebook") or ""
    names = [n for n in (req.get("names") or []) if isinstance(n, str)]
    extra = [n for n in (req.get("extra") or []) if isinstance(n, str) and n not in names]
    code_hash = req.get("codeHash")
    key = _nb_key(nb)
    d = _nb_dir(nb)
    # What is staged — or, in a kernel process that has staged nothing yet (the
    # first fetch since Pyx started, or since the app REPLACED the process),
    # what the previous one left on disk: Jupyter then only writes what changed.
    staged = _NB_STAGE.get(key) or _nb_stage_from_disk(nb) or {}
    t0 = time.perf_counter()
    searched = bool(req.get("live", True))
    kc, label = _jupyter_find(nb) if searched else (None, "")
    why = label if kc is None else ""
    live = False
    watch = [os.path.join(d, "meta.json")] + _jupyter_runtime_dirs()
    # While none of those files or folders changes, the answer stands (the app
    # then does not even ask) — unless a kernel was busy, failed to answer or
    # is still starting: that changes without touching any file.
    settled = bool(searched and kc is None and not _JUPYTER_LAST["busy"] and not _JUPYTER_LAST["unsure"]
                   and why in ("Jupyter no está abierto", "no está abierto en Jupyter"))
    if kc is not None:
        try:
            cur = staged
            same_run = bool(kc.run_id) and cur.get("source") == "jupyter" and cur.get("run") == kc.run_id
            if (same_run and set(names) | set(extra) <= set(cur.get("taken") or [])
                    and all(os.path.exists(it["path"]) for it in cur["items"].values() if it.get("path"))):
                # Nothing has run in Jupyter since the last copy: its values are
                # the ones held here. No pickling, no files: just the question.
                # (Known from the snapshot itself, so a new kernel process of
                # Pyx does not copy everything again.)
                cur = dict(cur, snapshot=False, label=cur.get("label") or label)
                if cur.get("codeHash") != code_hash:
                    # The notebook's FILE changed and nothing ran there: these
                    # values are still what Jupyter holds, and the snapshot
                    # follows the file — but `takenHash` remembers the code
                    # they were taken with, so the document can say so.
                    cur["codeHash"] = code_hash
                    _nb_write_meta(d, _nb_jupyter_meta(nb, cur))
                _NB_STAGE[key] = cur
                live = True
            else:
                os.makedirs(d, exist_ok=True)
                known = {n: it.get("hash") for n, it in (staged.get("items") or {}).items()
                         if it.get("path") and os.path.exists(it["path"])}
                man_path = os.path.join(d, "manifest.json")
                try:
                    os.remove(man_path)
                except OSError:
                    pass
                code = ("exec(%r, {'__builtins__': __builtins__, 'NS': globals(), 'NAMES': %r, 'EXTRA': %r, "
                        "'KNOWN': %r, 'OUT': %r, 'LIMIT': %d, 'BUDGET': %r, 'WRITE': True, 'CELLS': %r})") % (
                    _JUPYTER_TAKE, names, extra, known, d, _NB_EXTRA_LIMIT, _NB_EXTRA_BUDGET,
                    [c for c in (req.get("cells") or []) if isinstance(c, str)])
                mid = kc.execute(code)
                # Long enough for a big DataFrame; not the ten minutes it used
                # to wait for a kernel that started a long cell meanwhile.
                reply = kc.reply(mid, float(req.get("timeout") or os.environ.get("PYX_NB_TIMEOUT") or 120))
                status = ((reply or {}).get("content") or {}).get("status")
                if status != "ok":
                    raise RuntimeError("Jupyter no pudo entregar los valores (%s)" % (
                        ((reply or {}).get("content") or {}).get("evalue") or "sin respuesta"))
                with open(man_path, encoding="utf-8") as fh:
                    man = _json.load(fh)
                items = {}
                for n, r in man.items():
                    if r.get("same"):
                        items[n] = dict(staged["items"][n], deps=r.get("deps") or [], role=r.get("role"))
                    elif r.get("file"):
                        items[n] = {"hash": r["hash"], "path": r["file"], "type": r.get("type"),
                                    "deps": r.get("deps") or [], "role": r.get("role")}
                    else:
                        items[n] = r
                taken = set(names) | set(extra)
                if same_run:
                    # Nothing ran in Jupyter since the previous copy: what it
                    # took for ANOTHER document linked to this notebook (or for
                    # a \py{} since removed) is still current. Dropping it made
                    # two documents throw away each other's values in turn.
                    for n, it in (cur.get("items") or {}).items():
                        if n not in items and _nb_usable(it) and (not it.get("path") or os.path.exists(it["path"])):
                            items[n] = it
                    taken |= set(cur.get("taken") or [])
                now = time.time()
                _NB_STAGE[key] = {"source": "jupyter", "label": label, "when": now, "items": items,
                                  "python": kc.python, "run": kc.run_id or "", "taken": sorted(taken),
                                  "codeHash": code_hash,
                                  # The file's code when this run of the kernel
                                  # was first seen: a later copy of the SAME run
                                  # does not make an edited file "the code these
                                  # values came from".
                                  "takenHash": (cur.get("takenHash") if same_run else None) or code_hash}
                _nb_write_meta(d, _nb_jupyter_meta(nb, _NB_STAGE[key]))
                _nb_tidy(d, {it["path"] for it in items.values() if it.get("path")})
                live = True
        except Exception as e:
            why = _safe_str(e)
        finally:
            kc.close()
    if not live:
        # No live kernel: the snapshot, if it was taken from this very code
        # and holds every name the document asks for.
        try:
            with open(os.path.join(d, "meta.json"), encoding="utf-8") as fh:
                meta = _json.load(fh)
        except Exception:
            meta = None
        required = [n for n in (req.get("required") or names) if isinstance(n, str)]
        snap = (meta or {}).get("items") or {}
        # A name never asked for is lacking; one Jupyter did not have when the
        # values were taken is not (it is reported missing, as it was then).
        lacking = [n for n in required if n not in snap]
        if meta is None:
            snap_why = "aún no hay valores guardados"
        elif (meta.get("v") or 1) < _NB_FORMAT:
            # Saved by an older Pyx: its functions came without what they use.
            snap_why = "los valores guardados son de una versión anterior de Pyx"
        elif not code_hash or meta.get("codeHash") != code_hash:
            snap_why = "su código ha cambiado desde los valores guardados"
        elif lacking:
            snap_why = "los valores guardados no incluyen %s" % ", ".join(lacking[:5])
        elif not all(os.path.exists(it["path"]) for it in snap.values() if it.get("path")):
            snap_why = "faltan archivos de los valores guardados"
        else:
            snap_why = ""
        if not snap_why and meta.get("reads"):
            # Taken from Pyx's own run: still valid only while the data files
            # it read are the ones it read.
            for p, m, s in meta["reads"]:
                try:
                    st_ = os.stat(p)
                    changed = st_.st_mtime_ns // 1_000_000 != m or st_.st_size != s
                except OSError:
                    changed = True
                if changed:
                    snap_why = "han cambiado los datos que lee (%s)" % os.path.basename(p)
                    break
        watch += [r[0] for r in (meta or {}).get("reads") or [] if isinstance(r, list) and r]
        if snap_why:
            return {"source": None, "reason": "%s y %s" % (why, snap_why) if why else snap_why,
                    "watch": watch, "cacheable": settled}
        _NB_STAGE[key] = _nb_stage_of(meta)
    st = _NB_STAGE[key]
    items = st["items"]
    return {
        # Taken from Jupyter with OTHER code than the notebook's file has now
        # (edited since, not run there): the values may be behind the code.
        "codeChanged": bool(st.get("source") == "jupyter" and st.get("takenHash") and code_hash
                            and st["takenHash"] != code_hash),
        "watch": watch,
        "cacheable": settled and not live,
        "source": "snapshot" if st.get("snapshot") else st["source"],
        "from": st["source"], "label": st.get("label") or "", "when": st.get("when") or 0,
        "names": {n: (it.get("hash") or ("module:" + it["module"] if it.get("module") else "")) for n, it in items.items()
                  if _nb_usable(it)},
        # What loading the requested names brings along (what their functions use).
        "deps": [n for n in _nb_closure(items, names) if n not in names],
        "missing": [n for n in names if (items.get(n) or {}).get("missing")],
        "errors": {n: it["error"] for n, it in items.items() if it.get("error")},
        "why": why,
        "ms": round((time.perf_counter() - t0) * 1000),
    }


def _nb_usable(it):
    return bool(it) and not it.get("missing") and not it.get("error")


def _nb_closure(items, names):
    """`names` and everything they need (items' "deps"), in a stable order."""
    out, seen = [], set()
    todo = [n for n in names if _nb_usable(items.get(n))]
    while todo:
        n = todo.pop(0)
        if n in seen:
            continue
        seen.add(n)
        out.append(n)
        for d in items[n].get("deps") or []:
            if d not in seen and _nb_usable(items.get(d)):
                todo.append(d)
    return out


def _nb_token(items, n):
    """What a name IS, for "unchanged": its own hash and those of everything
    it uses (a function whose helper changed is not the same function)."""
    return "|".join(
        (items[d].get("hash") or ("module:" + items[d]["module"] if items[d].get("module") else ""))
        for d in _nb_closure(items, [n]))


def _nb_load(path, ns):
    """A fresh object from a value file. A class or function the pickle names
    in `__main__` is looked up in the notebook's own namespace first: that is
    where its classes live in Pyx."""
    import pickle

    def rebuild(code, name, defaults, kwdefaults, closure, version):
        # A function that travelled by code (_NB_COLLECT): bytecode is only
        # valid for the Python version that compiled it.
        if tuple(version) != tuple(sys.version_info[:2]):
            raise RuntimeError(
                "la función %s viene de Python %d.%d y Pyx usa Python %d.%d: elige en Pyx el mismo "
                "intérprete que el cuaderno (pestaña Python)" % ((name,) + tuple(version) + tuple(sys.version_info[:2])))
        import marshal
        cells = tuple(types.CellType(c) for c in closure) if closure is not None else None
        f = types.FunctionType(marshal.loads(code), ns, name, defaults, cells)
        f.__kwdefaults__ = kwdefaults
        return f

    class _Unpickler(pickle.Unpickler):
        def find_class(self, module, name):
            if module == "__pyx_rebuild__" and name == "rebuild":
                return rebuild
            if module == "__main__":
                root, _sep, rest = name.partition(".")
                obj = ns[root] if root in ns else NS.get(root)
                if obj is not None:
                    for part in rest.split(".") if rest else []:
                        obj = getattr(obj, part)
                    return obj
            return super().find_class(module, name)

    with open(path, "rb") as fh:
        return _Unpickler(fh).load()


# Each linked file's own namespace in Pyx: its functions run against ITS
# globals (as they did in Jupyter), with what they need — which never spills
# into the document's namespace. The document receives only the names it uses.
_NB_NS = {}
# What a linked file — or a cell — gave each name at its place in the
# document: \py{x} reads the x of the nearest file or cell ABOVE it when x is
# defined more than once (see _evals). entry key -> {name: value}
_SCOPES = {}


def _nb_load_items(items, todo, target, label):
    """Load the items `todo` into the namespace `target`: modules by import,
    functions and classes from their source, data as fresh unpickled
    objects — in whatever order they need each other (a decorator imported
    from a library before the class it decorates, a class before the
    objects of it). Passes until nothing more loads. Returns {name: error}."""
    import importlib
    errors = {}
    with _USER_CODE:
        for n in todo:
            it = items[n]
            if it.get("module"):
                try:
                    target[n] = importlib.import_module(it["module"])
                except Exception as e:
                    errors[n] = "%s: %s" % (type(e).__name__, _safe_str(e))

        def load(n):
            it = items[n]
            if it.get("source"):
                exec(compile(it["source"], label, "exec"), target)
                if n not in target:
                    raise RuntimeError("su código no define «%s»" % n)
                for a, v in (it.get("attrs") or {}).items():
                    if getattr(target[n], a, None) != v:
                        setattr(target[n], a, v)
            else:
                target[n] = _nb_load(it["path"], target)

        pending = [n for n in todo if not items[n].get("module")
                   and (items[n].get("source") or items[n].get("path"))]
        while pending:
            failed = []
            for n in pending:
                try:
                    load(n)
                except (NameError, AttributeError, ImportError) as e:
                    failed.append((n, e))  # maybe it needs one still to come
                except Exception as e:
                    errors[n] = "%s: %s" % (type(e).__name__, _safe_str(e))
            if len(failed) == len(pending):
                for n, e in failed:
                    errors[n] = "%s: %s" % (type(e).__name__, _safe_str(e))
                break
            pending = [n for n, _e in failed]
    return errors


def _nb_restore(req):
    """Jupyter closed and the notebook's code (or a data file) changed since
    Pyx last ran it: put back EVERYTHING that run left in the namespace —
    every variable of the notebook, saved by _nb_save(full) — and hand the
    app the ledger of the cells it came from (key, code hash, what each
    defined and read). The dependency graph then runs only the cells that
    changed and what depends on them, instead of the whole notebook. Nothing
    of this is used when the snapshot is not a full one."""
    import json as _json
    t0 = time.perf_counter()
    nb = req.get("notebook") or ""
    d = _nb_dir(nb)
    try:
        with open(os.path.join(d, "meta.json"), encoding="utf-8") as fh:
            meta = _json.load(fh)
    except Exception:
        return {"ok": False, "reason": "no hay valores guardados"}
    ledger = meta.get("ledger")
    facts = meta.get("facts")
    if (meta.get("v") or 1) < _NB_FORMAT or not ledger or not facts:
        return {"ok": False, "reason": "los valores guardados no son completos"}
    items = meta.get("items") or {}
    todo = [n for n, it in items.items() if _nb_usable(it)
            and (not it.get("path") or os.path.exists(it["path"]))]
    folder = os.path.dirname(os.path.abspath(nb))
    if folder and os.path.isdir(folder) and folder not in sys.path:
        sys.path.append(folder)
    # Run-mode semantics: the notebook's cells live in the document's
    # namespace (as if they had just run there).
    _CODE_HOME["<%s>" % os.path.basename(nb)] = folder
    errors = _nb_load_items(items, todo, NS, "<%s>" % os.path.basename(nb))
    loaded = [n for n in todo if n not in errors and n in NS]
    # What was known of the objects, for the rest of the session; and the names
    # that are not what they were: those that shared an object, or kept
    # something from call to call.
    groups = [g for g in (set(g).intersection(items) for g in facts["aliases"]) if len(g) > 1]
    live = set(facts["live"]).intersection(items)
    _SHARED.update(map(frozenset, groups))
    _LIVE.update(live)
    _WERE_MUTABLE.update(facts["mutable"])
    for n, tops in facts["types"].items():
        if n in items:
            _TYPES[n] = sorted(set(tops).union(_TYPES.get(n, ())))
    return {"ok": True, "ledger": ledger, "loaded": loaded, "errors": errors,
            "modules": [n for n in loaded if items[n].get("module")], "apart": sorted(live.union(*groups)),
            "when": meta.get("when"), "codeHash": meta.get("codeHash"),
            "immutable": _immutable_names(), "facts": _object_facts(),
            "ms": round((time.perf_counter() - t0) * 1000)}


def _nb_apply(req):
    """Put the staged values of a notebook into the namespace: modules by
    import, the notebook's functions and classes from their source, data as
    fresh unpickled objects — everything first into the notebook's own
    namespace, then the names the document uses into the document's. Reports
    which names hold what they held after the previous apply (the dependency
    graph's early cutoff)."""
    nb = req.get("notebook") or ""
    key = _nb_key(nb)
    st = _NB_STAGE.get(key)
    if not st:
        # A kernel process that staged nothing: the app replaces the process
        # when a run leaves it unusable (and may do so between its fetch and
        # this apply), and what the previous one staged is on disk.
        st = _nb_stage_from_disk(nb)
        if not st:
            return {"ok": False, "error": "los valores del cuaderno no están preparados"}
        _NB_STAGE[key] = st
    items = st["items"]
    names = [n for n in (req.get("names") or []) if _nb_usable(items.get(n))]
    todo = _nb_closure(items, names)
    # A module or a pickled function of the project next to the notebook
    # (`from utilidades import f`) imports from the notebook's folder.
    folder = os.path.dirname(os.path.abspath(nb))
    if folder and os.path.isdir(folder) and folder not in sys.path:
        sys.path.append(folder)
    fns = {"__builtins__": builtins, "__name__": "__main__"}
    _NB_NS[key] = fns
    _CODE_HOME["<%s>" % os.path.basename(nb)] = folder
    errors = _nb_load_items(items, todo, fns, "<%s>" % os.path.basename(nb))
    # Something a function only USES that could not travel (IPython's own
    # `open`, say) is not the document's problem: the builtin serves.
    # ...but it is SAID (it used to vanish): when the function is then called
    # and fails with a NameError, the log already names what did not arrive.
    dep_errors = {}
    for n in list(errors):
        if (items.get(n) or {}).get("role") == "dep" and n not in names:
            e = errors.pop(n)
            if not hasattr(builtins, n):
                dep_errors[n] = e
    # ...and what could not even be COPIED from Jupyter (not picklable): the
    # same story one step earlier.
    walk, met = list(todo), set(todo)
    while walk:
        for dn in items[walk.pop()].get("deps") or []:
            if dn in met:
                continue
            met.add(dn)
            it = items.get(dn) or {}
            if it.get("error") and dn not in names and not hasattr(builtins, dn):
                dep_errors.setdefault(dn, it["error"])
            elif _nb_usable(it):
                walk.append(dn)
    last = _NB_APPLIED.setdefault(key, {})
    unchanged, given = [], {}
    for n in names:
        if n not in fns:
            continue
        NS[n] = fns[n]
        given[n] = fns[n]
        # Unchanged only if what it uses is unchanged too: a function whose
        # helper was edited in Jupyter behaves differently with the same code.
        token = _nb_token(items, n)
        if token and last.get(n) == token:
            unchanged.append(n)
        last[n] = token
    _SCOPES[req.get("key") or key] = given
    # A value that cannot be loaded is reported, and the rest still arrive:
    # a cell that reads it then fails with a NameError the report explains.
    hint = ""
    other = st.get("python") or ""
    if errors and other and os.path.normcase(os.path.abspath(other)) != os.path.normcase(os.path.abspath(sys.executable)):
        # A value saved by one Python (numpy 2, pandas 2.2…) does not always
        # load in another: say which two are involved.
        if st.get("source") == "jupyter":
            hint = ("Jupyter usa %s y Pyx usa %s: si un valor no se puede cargar, elige en Pyx el mismo "
                    "intérprete que el cuaderno (pestaña Python)." % (other, sys.executable))
        else:
            hint = ("Estos valores se guardaron con %s y Pyx usa ahora %s: vuelve a compilar con «Ejecutar todo» "
                    "para calcularlos con el intérprete actual." % (other, sys.executable))
    return {"ok": True, "unchanged": unchanged, "errors": errors, "depErrors": dep_errors, "hint": hint}


def _nb_collect(ns, names, extra, out_dir, known=None, cells=None):
    """The collector (_NB_COLLECT) over `ns`: the items for `names` and what
    they need, plus the small extras."""
    g = {"__builtins__": builtins, "NS": ns, "HOME": NS, "NAMES": list(names), "EXTRA": list(extra),
         "KNOWN": dict(known or {}), "OUT": out_dir, "LIMIT": _NB_EXTRA_LIMIT,
         "BUDGET": _NB_EXTRA_BUDGET, "WRITE": False, "CELLS": list(cells or [])}
    exec(_NB_COLLECT, g)
    items = {}
    for n, r in g["res"].items():
        if r.get("file"):
            it = dict(r)
            it["path"] = it.pop("file")
            items[n] = it
        else:
            items[n] = r
    return items


def _nb_save(req):
    """After Pyx itself ran the notebook: its values for the document, with
    what they need, as the notebook's snapshot (and the data files they were
    computed from)."""
    nb = req.get("notebook") or ""
    key = _nb_key(nb)
    d = _nb_dir(nb)
    os.makedirs(d, exist_ok=True)
    names = [n for n in (req.get("names") or []) if isinstance(n, str)]
    extra = [n for n in (req.get("extra") or []) if isinstance(n, str) and n not in names]
    # The file's own values: what its cells gave each name when they ran
    # (_scope_capture), over what the namespace holds now — a file linked
    # further down may have given the same names other values since.
    ns = NS
    own = {}
    for k in req.get("scopes") or []:
        own.update(_SCOPES.get(k) or {})
    if own:
        ns = dict(NS)
        ns.update(own)
    # `fresh`: the names the cells that ran THIS time defined (or modified).
    # Every other value is the one already saved — not pickled again: a
    # 600 000-row DataFrame no cell touched costs nothing to keep.
    fresh = req.get("fresh")
    prev = {}
    if isinstance(fresh, list):
        try:
            import json as _json
            with open(os.path.join(d, "meta.json"), encoding="utf-8") as fh:
                old = _json.load(fh)
            # (`since`: the snapshot this namespace's values are the ones of.)
            if (old.get("v") or 1) >= _NB_FORMAT and old.get("ledger") and old.get("when") == req.get("since"):
                prev = {n: it for n, it in (old.get("items") or {}).items()
                        if n not in fresh and n in names and _nb_usable(it)
                        and (not it.get("path") or os.path.exists(it["path"]))}
        except Exception:
            prev = {}
    with _USER_CODE:
        items = _nb_collect(ns, [n for n in names if n not in prev], extra, d,
                            cells=[c for c in (req.get("cells") or []) if isinstance(c, str)])
    for n, it in prev.items():
        items.setdefault(n, it)
    # The data files the notebook's cells read ([path, mtime ms, size]): a
    # snapshot computed from a spreadsheet that has changed since is stale.
    reads = [r for r in (req.get("reads") or []) if isinstance(r, list) and len(r) == 3]
    meta = {"v": _NB_FORMAT, "notebook": nb, "codeHash": req.get("codeHash"), "source": "pyx", "label": "Pyx",
            "when": time.time(), "items": items, "reads": reads, "python": sys.executable}
    # The cells these values came from (full snapshot): _nb_restore hands
    # them back so only the cells that change run again.
    if isinstance(req.get("ledger"), list):
        meta["ledger"] = req["ledger"]
        _immutable_names()
        meta["facts"] = dict(_object_facts(), mutable=sorted(_WERE_MUTABLE.intersection(items)))
    _nb_write_meta(d, meta)
    _nb_tidy(d, {it["path"] for it in items.values() if it.get("path")})
    _NB_STAGE[key] = _nb_stage_of(meta)
    _NB_APPLIED[key] = {n: _nb_token(items, n) for n, it in items.items() if _nb_usable(it)}
    return {"when": meta["when"], "saved": sorted(n for n, it in items.items() if _nb_usable(it) and it.get("role") != "dep"),
            "errors": {n: it["error"] for n, it in items.items() if it.get("error")}}


def _nb_names(req):
    """The variables a linked notebook offers (for \\py{} completion): its live
    Jupyter kernel's, else those of its snapshot. Nothing is copied."""
    import json as _json
    nb = req.get("notebook") or ""
    out = {}
    kc, _label = _jupyter_find(nb)
    if kc is not None:
        try:
            expr = ("{k: type(v).__name__ for k, v in list(globals().items()) if not k.startswith('_') "
                    "and k not in ('In', 'Out', 'get_ipython', 'exit', 'quit') "
                    "and type(v).__name__ != 'module'}")
            mid = kc.execute("", {"v": expr})
            reply = kc.reply(mid, 1.5) or {}
            data = ((reply.get("content") or {}).get("user_expressions") or {}).get("v") or {}
            got = ast.literal_eval((data.get("data") or {}).get("text/plain", "{}"))
            if isinstance(got, dict):
                out = {str(k): str(v) for k, v in got.items()}
        except Exception:
            out = {}
        finally:
            kc.close()
        if out:
            return {"names": out, "source": "jupyter"}
    try:
        with open(os.path.join(_nb_dir(nb), "meta.json"), encoding="utf-8") as fh:
            items = (_json.load(fh) or {}).get("items") or {}
        out = {n: it.get("type") or ("función" if it.get("source") else "") for n, it in items.items()
               if _nb_usable(it) and not it.get("module")}
    except Exception:
        out = {}
    return {"names": out, "source": "snapshot" if out else None}


def _scope_capture(req):
    """After a cell (or a file's cells) ran: what it gave each name, for the
    \\py{} below it when a later cell or file gives the name another value."""
    names = [n for n in (req.get("names") or []) if isinstance(n, str) and n in NS]
    _SCOPES[req.get("key") or ""] = {n: NS[n] for n in names}
    return {"captured": names}


def _nblink(req):
    op = req.get("nblink")
    sink = _CellIO()
    _STDOUT.point_to(sink)
    _STDERR.point_to(sink)
    try:
        if op == "fetch":
            return _nb_fetch(req)
        if op == "apply":
            return _nb_apply(req)
        if op == "save":
            return _nb_save(req)
        if op == "names":
            return _nb_names(req)
        if op == "restore":
            return _nb_restore(req)
        if op == "capture":
            return _scope_capture(req)
        return {"error": "operación desconocida: %s" % op}
    except KeyboardInterrupt:
        # «Detener» while a notebook's values were on their way: said as what
        # it is, and the kernel lives on.
        return {"source": None, "ok": False, "interrupted": True, "reason": "interrumpido",
                "error": "interrumpido por el usuario"}
    except BaseException as e:
        return {"source": None, "ok": False, "reason": "%s: %s" % (type(e).__name__, _safe_str(e)),
                "error": "%s: %s" % (type(e).__name__, _safe_str(e))}
    finally:
        _STDOUT.point_to(_BG_OUT)
        _STDERR.point_to(_BG_ERR)


def _forget(names):
    """Delete names a removed or edited cell no longer defines."""
    gone = []
    for n in names or []:
        if isinstance(n, str) and not n.startswith("__") and n in NS:
            try:
                del NS[n]
                gone.append(n)
            except Exception:
                pass
    return gone


