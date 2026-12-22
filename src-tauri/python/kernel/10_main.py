# ---------------------------------------------------------------------------
# which files a cell reads
# ---------------------------------------------------------------------------
# A compile skips the cells the kernel already ran, when their CODE did not
# change. Code is not all a cell depends on: `pd.read_excel("datos.xlsx")`
# gives a different result the moment the spreadsheet changes, with the same
# code — and the PDF kept the old numbers. So the kernel notes every file a
# cell opens for reading (open() is what pandas, openpyxl, numpy, PIL, csv and
# json all go through), and the app re-runs from the start when one of them
# is no longer what the cell read.
_READS = {}            # path -> (mtime ms, size), for the cell running now
_READS_ON = [False]
_READS_MAX = 500
_ORIG_OPEN = None


def _note_read(file):
    if isinstance(file, int) or len(_READS) >= _READS_MAX:
        return
    try:
        p = os.path.abspath(os.fspath(file))
    except Exception:
        return
    if not isinstance(p, str) or p in _READS:
        return
    n = os.path.normcase(p)
    roots = _ROOTS_CACHE or ()
    if any(n.startswith(r + os.sep) for r in roots):
        return  # the Python installation
    doc = os.path.normcase(_DOC_DIR) if _DOC_DIR else None
    in_project = bool(doc) and n.startswith(doc.rstrip("\\/") + os.sep)
    if not in_project:
        # Outside the document's folder: never the temp folder (scratch files
        # a cell writes and reads back) …
        tmp = os.path.normcase(os.path.abspath(os.environ.get("TEMP") or os.environ.get("TMPDIR") or "/tmp"))
        if n.startswith(tmp + os.sep):
            return
    # … and never the caches and settings of tools (~/.matplotlib, ~/.ipython,
    # a .venv, .cache…), wherever they are.
    parts = (n[len(doc):] if in_project else n).replace("\\", "/").split("/")
    if any(part.startswith(".") and part not in (".", "..") for part in parts):
        return
    try:
        st = os.stat(p)
    except OSError:
        return
    import stat as _stat
    if not _stat.S_ISREG(st.st_mode):
        return
    _READS[p] = (st.st_mtime_ns // 1_000_000, st.st_size)


def _home_path(file, mode):
    """A relative path opened for reading that is not in the working folder:
    where it is in the folder of the code that asks for it, or None.

    A linked notebook's `cargar()` reads "Datos.csv" from the notebook's own
    folder — in Jupyter that IS the working folder. Called later from a cell
    of the document (or a \\py{}), it ran in the document's folder and failed
    with FileNotFoundError; only \\py{} was helped, by evaluating the whole
    expression AGAIN in every linked folder (twice its side effects). So the
    callers are walked: the first one whose code came from another folder — a
    cell that ran there (_CODE_HOME), a linked file's own namespace (_NB_NS) —
    and has the file, gives the path. Only ever after the normal open failed:
    a file in the working folder always wins."""
    if not isinstance(mode, str) or any(c in mode for c in "wax+"):
        return None
    try:
        rel = os.fspath(file)
    except TypeError:
        return None
    if not isinstance(rel, str) or not rel or os.path.splitdrive(rel)[0] or rel[0] in "/\\":
        return None
    try:
        here = os.path.normcase(os.getcwd())
    except OSError:
        here = None
    spaces = {id(g): os.path.dirname(k) for k, g in list(_NB_NS.items())}
    tried = set()
    frame = sys._getframe(2)
    try:
        for _ in range(200):
            if frame is None:
                break
            home = _CODE_HOME.get(frame.f_code.co_filename) or spaces.get(id(frame.f_globals))
            if home and home not in tried:
                tried.add(home)
                if os.path.normcase(home) != here:
                    found = os.path.join(home, rel)
                    if os.path.isfile(found):
                        return found
            frame = frame.f_back
    finally:
        del frame
    return None


def _install_read_tracking():
    global _ORIG_OPEN
    import builtins
    if _ORIG_OPEN is not None:
        return
    _ORIG_OPEN = builtins.open

    def open(file, mode="r", *args, **kwargs):  # noqa: A001 - the builtin's name
        try:
            f = _ORIG_OPEN(file, mode, *args, **kwargs)
        except FileNotFoundError:
            found = _home_path(file, mode)
            if found is None:
                raise
            f = _ORIG_OPEN(found, mode, *args, **kwargs)
            file = found
        if _READS_ON[0] and isinstance(mode, str) and not any(c in mode for c in "wax+"):
            try:
                _note_read(file)
            except Exception:
                pass
        return f

    open.__doc__ = _ORIG_OPEN.__doc__
    builtins.open = open
    io.open = open


def handle(req):
    restart = None
    if req.get("reset"):
        if _TAINT:
            # The document modified a library in this process: only a new
            # process is a clean slate. The app replaces this one.
            restart = list(_TAINT)
        _reset_session(req.get("cwd"))
    _enter_cwd(req.get("cwd"))
    if restart is not None:
        # Nothing runs in this process any more: the app replaces it and
        # sends the request again to the new one.
        return {"id": req.get("id"), "ok": True, "stdout": "", "stderr": "",
                "result": None, "error": None, "displays": [], "render": None,
                "images": [], "restart": restart}

    if "prewarm" in req:
        return {"id": req.get("id"), "ok": True, "prewarm": _prewarm(req.get("prewarm") or [])}
    if "evals" in req:
        return {"id": req.get("id"), "ok": True, "evals": _evals(req)}
    if "lint" in req:
        return {"id": req.get("id"), "ok": True, "lint": _lint(req.get("lint"))}
    if "forget" in req:
        return {"id": req.get("id"), "ok": True, "forgot": _forget(req.get("forget"))}
    if "starnames" in req:
        return {"id": req.get("id"), "ok": True, "starnames": _star_names(req.get("starnames"))}
    if "nblink" in req:
        return {"id": req.get("id"), "ok": True, **_nblink(req)}
    if "complete" in req:
        return {"id": req.get("id"), "ok": True, **_complete(req)}
    if "inspect" in req:
        return {"id": req.get("id"), "ok": True, "inspect": _inspect(req)}
    if "macro" in req:
        return {"id": req.get("id"), "ok": True, **_macro(req)}
    return _run_request(req)


# ---------------------------------------------------------------------------
# interrupt support
# ---------------------------------------------------------------------------
# The executing thread's id, so an interrupt can be aimed at it. Set by the
# worker; read by the reader thread.
_exec_tid = None
_interrupt_pending = False   # an async KeyboardInterrupt is in flight
_interrupt_deferred = False  # Stop arrived during the kernel's own work
_exec_lock = threading.Lock()
_in_user_code = False        # the worker is running the document's code
_busy = False                # the worker is handling a request
# Where the kernel waits between requests: never a folder of the user's.
_IDLE_DIR = os.path.abspath(os.environ.get("TEMP") or os.environ.get("TMPDIR") or os.path.expanduser("~"))


def _raise_in_thread(tid, exctype):
    """Deliver (or clear, with exctype=None) an asynchronous exception in a
    thread. This is the mechanism behind Jupyter's interrupt: the running cell
    raises KeyboardInterrupt at its next bytecode boundary, and everything it
    had already computed stays in the namespace."""
    if tid is None:
        return
    obj = ctypes.py_object(exctype) if exctype is not None else ctypes.py_object()
    try:
        ctypes.pythonapi.PyThreadState_SetAsyncExc(ctypes.c_ulong(tid), obj)
    except Exception:
        pass


def _request_interrupt():
    """Stop, as the app sends it.

    A KeyboardInterrupt is aimed at the worker ONLY while it runs the
    document's own code (a cell, a \\py{} expression, an import it asked
    for). Anywhere else it would land in the kernel's housekeeping — a reset
    half done, a response never written. So: during the kernel's own work of
    a request the Stop is DEFERRED to the moment that request's user code
    starts; between requests it is a no-op, as in Jupyter. (An interrupt that
    fired in `req_q.get()` used to kill the worker thread, and one that fired
    between taking a request and starting it lost the request: the app then
    waited forever.)"""
    global _interrupt_pending, _interrupt_deferred
    with _exec_lock:
        if _exec_tid is None:
            return
        if _in_user_code:
            _interrupt_pending = True
            _raise_in_thread(_exec_tid, KeyboardInterrupt)
        elif _busy:
            _interrupt_deferred = True


def _set_user_code(active):
    """Enter/leave the interruptible window. Leaving also cancels an interrupt
    still in flight, so it cannot fire in the kernel's own code."""
    global _in_user_code, _interrupt_pending
    with _exec_lock:
        _in_user_code = active
        if not active and _interrupt_pending:
            _raise_in_thread(_exec_tid, None)
            _interrupt_pending = False


def _set_busy(active):
    global _busy, _interrupt_deferred, _in_user_code, _interrupt_pending
    with _exec_lock:
        _busy = active
        _interrupt_deferred = False
        if not active:
            _in_user_code = False
            if _interrupt_pending:
                _raise_in_thread(_exec_tid, None)
                _interrupt_pending = False


class _UserCode:
    """`with _USER_CODE:` — the document's code runs here, and only here can
    a Stop reach it. A Stop that came while the kernel was preparing the run
    fires right at the start."""

    def __enter__(self):
        global _in_user_code, _interrupt_deferred
        with _exec_lock:
            fire = _interrupt_deferred
            _interrupt_deferred = False
            if not fire:
                _in_user_code = True
        if fire:
            raise KeyboardInterrupt
        return self

    def __exit__(self, *_exc):
        _set_user_code(False)
        return False


_USER_CODE = _UserCode()


_SURROGATE = re.compile("[\ud800-\udfff]")


def _frame_text(resp):
    """One protocol line. A lone surrogate (print('\\ud800'), bytes decoded
    with surrogateescape, odd file names) is legal in a Python str but not in
    JSON text: serde_json rejects the \\udXXX escape, the app dropped the
    frame and waited forever. Pair what pairs, replace the rest with U+FFFD.
    NaN/Infinity are not JSON either (serde_json rejects them too): refused
    here, so the caller sends an explicit error instead of a lost frame."""
    s = json.dumps(resp, ensure_ascii=False, default=_safe_str, allow_nan=False)
    if _SURROGATE.search(s):
        s = s.encode("utf-16", "surrogatepass").decode("utf-16", "replace")
    return s + "\n"


_INTERRUPTED_MSG = ("ejecución interrumpida. Las variables calculadas hasta "
                    "aquí siguen en memoria.")


def _failure(req, exc):
    """The response a request gets when it could not complete normally —
    never no response at all."""
    rid = req.get("id") if isinstance(req, dict) else None
    interrupted = exc is None or isinstance(exc, KeyboardInterrupt)
    if isinstance(req, dict) and "evals" in req:
        why = "KeyboardInterrupt: interrumpido" if interrupted else "%s: %s" % (
            type(exc).__name__, _safe_str(exc))
        return {"id": rid, "ok": True, "evals": {
            e: {"ok": False, "value": why} for e in (req.get("evals") or []) if isinstance(e, str)}}
    if isinstance(req, dict) and "lint" in req:
        return {"id": rid, "ok": True, "lint": []}
    if isinstance(req, dict) and "prewarm" in req:
        return {"id": rid, "ok": True, "prewarm": {}}
    if interrupted:
        return {"id": rid, "ok": False, "stdout": "", "stderr": "", "result": None,
                "error": {"type": "KeyboardInterrupt", "msg": _INTERRUPTED_MSG,
                          "line": None, "frames": [], "syntax": None},
                "displays": [], "render": None, "images": []}
    try:
        tb = "".join(traceback.format_exception(type(exc), exc, exc.__traceback__))
    except BaseException:
        tb = "%s: %s" % (type(exc).__name__, _safe_str(exc))
    return {"id": rid, "ok": False, "stdout": "", "stderr": tb, "result": None,
            "error": None, "displays": [], "render": None, "images": []}


def _respond(req):
    """handle() with a guarantee: a request that was taken ALWAYS gets a
    response. Whatever is cut short — by a Stop, by a bug — answers with an
    explicit failure instead of leaving the app waiting forever."""
    resp = _failure(req, None)  # the answer if everything below is cut short
    try:
        _set_busy(True)
        resp = handle(req)
    except BaseException as exc:
        try:
            resp = _failure(req, exc)
        except BaseException:
            pass
    while True:
        try:
            _set_busy(False)
            break
        except KeyboardInterrupt:
            continue
    return resp


_LAST_IO = 0.0  # perf_counter of the last request read / response written


def _write_frame(resp):
    """Write one response; False when the app has gone (closed pipe)."""
    global _LAST_IO
    rid = resp.get("id") if isinstance(resp, dict) else None
    text = None
    for _ in range(3):
        try:
            text = _frame_text(resp)
            break
        except KeyboardInterrupt:
            continue
        except Exception as e:
            resp = {"id": rid, "ok": False, "stdout": "", "result": None, "error": None,
                    "stderr": "Pyx: la respuesta no se pudo enviar (%s)" % _safe_str(e),
                    "displays": [], "render": None, "images": []}
    if text is None:
        try:
            rid_json = json.dumps(rid)
        except Exception:
            rid_json = "null"
        text = ('{"id": %s, "ok": false, "stdout": "", "stderr": "Pyx: respuesta '
                'no enviada", "result": null, "error": null, "displays": [], '
                '"render": null, "images": []}\n' % rid_json)
    while True:
        try:
            _REAL_STDOUT.write(text)
            _REAL_STDOUT.flush()
            _LAST_IO = time.perf_counter()  # the next request is likely close
            return True
        except KeyboardInterrupt:
            continue
        except (OSError, ValueError):
            return False


def _worker(req_q):
    """Execute requests one at a time and write their responses."""
    global _exec_tid
    _exec_tid = threading.get_ident()
    while True:
        try:
            req = req_q.get()
        except KeyboardInterrupt:
            continue
        if req is None:
            return
        resp = _respond(req)
        try:
            _STDOUT.point_to(_BG_OUT)
            _STDERR.point_to(_BG_ERR)
            sys.stdout, sys.stderr = _STDOUT, _STDERR
            # Leave the project folder between requests. On Windows no folder
            # can be renamed, moved or deleted while it is some process's
            # current directory: with the kernel parked in it, the user could
            # not rename their own project folder until Pyx was closed. Every
            # request sets its cwd again before running anything.
            os.chdir(_IDLE_DIR)
        except BaseException:
            pass
        if not _write_frame(resp):
            return


def _request_lines(stream):
    """Yield protocol lines, never leaving a blocking read in flight.

    On Windows, a pending blocking read on the stdin pipe stops native
    extension modules from loading in EVERY other thread of the process: with
    the reader parked on the pipe, `import numpy` (or matplotlib, pandas…)
    inside a cell never returned. The cell hung, the compile hung behind it,
    and the interrupt could not even be read — because reading it was the very
    thing that was blocked. Reproduced down to twenty lines: main thread on a
    pipe read + `import numpy` in another thread = deadlock; the same import
    with the main thread asleep takes 0.2 s.

    So: ask the pipe what it already holds, read exactly that, and sleep. The
    sleep starts at 2 ms right after a message and grows to 20 ms while the
    app is quiet, so a compile's burst of requests is not paced at 20 ms per
    round trip. On Linux the plain blocking iteration is kept.
    """
    if os.name != "nt":
        for line in stream:
            yield line
        return

    import msvcrt
    from ctypes import wintypes

    k32 = ctypes.windll.kernel32
    avail = wintypes.DWORD()
    try:
        fd = stream.fileno()
        handle = wintypes.HANDLE(msvcrt.get_osfhandle(fd))
        if not k32.PeekNamedPipe(handle, None, 0, None, ctypes.byref(avail), None):
            raise OSError("stdin is not a pipe")
    except Exception:
        for line in stream:  # a console or a file: nothing to poll
            yield line
        return

    buf = b""
    global _LAST_IO
    while True:
        if not k32.PeekNamedPipe(handle, None, 0, None, ctypes.byref(avail), None):
            return  # the other end closed
        if not avail.value:
            # A compile is a BURST of requests, each sent the moment the
            # previous answer arrives: for a moment after any message in or
            # out, look every millisecond (a round trip took 7-12 ms with the
            # old 2-20 ms back-off); quiet for longer, every 20 ms.
            time.sleep(0.001 if time.perf_counter() - _LAST_IO < 0.3 else 0.02)
            continue
        _LAST_IO = time.perf_counter()
        chunk = os.read(fd, avail.value)
        if not chunk:
            return
        buf += chunk
        while b"\n" in buf:
            line, buf = buf.split(b"\n", 1)
            yield line.decode("utf-8", "replace")


def main():
    global _REAL_STDOUT
    # Take exclusive ownership of the protocol pipes. From here on, user code
    # can never reach the real stdout/stdin — not from Python, not from C, not
    # from a child process — so the JSON framing is physically incorruptible.
    try:
        proto_in, proto_out = _isolate_protocol_fds()
        _REAL_STDOUT = io.TextIOWrapper(io.FileIO(proto_out, "w"), encoding="utf-8",
                                        errors="strict", newline="\n", write_through=True)
        real_stdin = io.TextIOWrapper(io.FileIO(proto_in, "r"), encoding="utf-8",
                                      errors="replace")
    except Exception:
        _REAL_STDOUT = sys.stdout
        real_stdin = sys.stdin
    sys.stdin = sys.__stdin__ = _StdinGuard()
    sys.stdout = sys.__stdout__ = _STDOUT
    sys.stderr = sys.__stderr__ = _STDERR

    # sys.path[0] is the folder of THIS script's temp copy (%TEMP%): any X.py
    # lying in %TEMP% would shadow library X. The project folder takes that
    # slot per request instead (_enter_cwd).
    here = os.path.dirname(os.path.abspath(__file__))
    if sys.path and os.path.normcase(os.path.abspath(sys.path[0] or ".")) == os.path.normcase(here):
        sys.path.pop(0)
    # The user namespace is sys.modules["__main__"] (the kernel stays reachable).
    sys.modules["_pyx_kernel"] = sys.modules.get("__main__")
    sys.modules["__main__"] = _USER_MAIN
    _init_user_ns()
    _patch_console_input()
    try:
        _installed_roots()
        _fresh_loader_details()
        sys.path_hooks.insert(0, _project_path_hook)
    except Exception:
        pass

    _install_import_hook()
    _install_kernel_builtins()
    _install_read_tracking()
    _snapshot_process_state()  # what a reset restores

    req_q = queue.Queue()
    worker = threading.Thread(target=_worker, args=(req_q,), daemon=True)
    worker.start()

    _REAL_STDOUT.write(_frame_text({"type": "ready", "python": sys.version.split()[0]}))
    _REAL_STDOUT.flush()

    # READER loop. It must never execute anything itself: staying free is what
    # lets a control message be seen while a cell is still running.
    for line in _request_lines(real_stdin):
        line = line.strip()
        if not line:
            continue
        try:
            req = json.loads(line)
        except Exception:
            continue
        if not isinstance(req, dict):
            continue
        kind = req.get("type")
        if kind == "shutdown":
            break
        if kind == "interrupt":
            _request_interrupt()
            continue
        req_q.put(req)

    req_q.put(None)
    worker.join(timeout=1.0)
    # Exit NOW. A normal interpreter exit waits for every non-daemon thread
    # a cell started (a `while True` worker, a server): the app's restart
    # then waited on this process forever.
    try:
        _REAL_STDOUT.flush()
    except Exception:
        pass
    os._exit(0)


if __name__ == "__main__":
    main()
