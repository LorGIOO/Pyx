# ---------------------------------------------------------------------------
# linked Jupyter notebooks (\pynotebook): their VALUES, not their code
# ---------------------------------------------------------------------------
# A notebook the user runs in Jupyter (VS Code, JupyterLab) already holds its
# results in that kernel, and running it again in Pyx repeated minutes of
# work. So the document takes the variables it uses from the notebook's LIVE
# kernel — pickled there, loaded here, nothing executed — and keeps them on
# disk as the notebook's snapshot, which keeps serving while the notebook's
# code is unchanged, Jupyter open or not. Only when neither exists does the
# app run the notebook's cells (and then the snapshot is taken from that run).
#
# Every value applied to the namespace is a FRESH unpickled object: a cell of
# the document that modifies a DataFrame in place can never change what the
# next run receives.
_NB_STAGE = {}       # notebook key -> {"source", "when", "label", "items": {name: item}}
_NB_APPLIED = {}     # notebook key -> {name: hash last applied}
_JUPYTER_SEEN = {}   # notebook key -> connection file that served it last
_BUSY_KERNELS = {}   # connection file -> monotonic time until which it counts as busy
# What the last search for a notebook's kernel could not settle: a kernel that
# did not answer, a connection file too new to call dead. While either holds,
# "Jupyter is not there" may stop being true without any file changing.
_JUPYTER_LAST = {"busy": False, "unsure": False, "error": ""}

# Evaluated in the user's Jupyter kernel (user_expressions: nothing runs, no
# history): which notebook it serves — VS Code, JupyterLab/Notebook — and its
# working directory, as "path<newline>cwd".
_JUPYTER_PROBE = ("(globals().get('__vsc_ipynb_file__') or globals().get('__session__') "
                  "or __import__('os').environ.get('JPY_SESSION_NAME') or '') + chr(10) "
                  "+ __import__('os').getcwd()")
# ... and how many cells it has run (with its process: a restarted kernel
# counts from 1 again): while that is the same, nothing has run there since
# the last copy, and its values are the ones Pyx holds.
# (A separate expression: a kernel that is not IPython fails only this one.)
_JUPYTER_COUNT = "'%d:%s' % (__import__('os').getpid(), get_ipython().execution_count)"

# Run in the user's Jupyter kernel, in a PRIVATE namespace (nothing is left
# in theirs; silent and outside the history) — and in Pyx's own kernel after
# Pyx ran a notebook itself (_nb_save). Each requested variable is written to
# `OUT` unless its hash is the one Pyx already holds; modules go by name,
# functions and classes of the notebook by source.
#
# WITH WHAT THEY NEED: a function of the notebook reads other variables of the
# notebook when it is called (`def filas_ln(r, n): ... dict_lognormal[r] ...
# np.log(...)`), and a value of a class defined in the notebook needs that
# class. Copying only the names the document writes gave a function that
# failed with NameError the moment \py{} called it. Every item records the
# names it depends on ("deps", read from its source or its pickle), and those
# are taken too, transitively — role "dep": they go to the notebook's own
# namespace in Pyx, not to the document's.
_NB_COLLECT = r'''
import pickle, pickletools, hashlib, json, os, sys, types, inspect, time, builtins, ast, textwrap, linecache, io, marshal
res = {}
CELLS = globals().get("CELLS") or []
# The namespace the notebook's functions were defined in. Usually NS itself;
# but Pyx may collect over a COPY of its namespace (with the file's own
# values on top, _nb_save), whose functions still point at the original.
# Checking only `is NS` then took every function for a foreign one: it was
# pickled by name, and could not be loaded back — the document lost the
# notebook's functions on the next compile with Jupyter closed.
_HOMES = tuple(h for h in (NS, globals().get("HOME")) if h is not None)
def _home(g):
    return any(g is h for h in _HOMES)

def _class_source(cls):
    # inspect cannot find a class typed in a Jupyter cell (its module has no
    # file); its methods know their cell, and the cell holds the class.
    for v in list(vars(cls).values()):
        f = getattr(v, "__func__", v)
        f = getattr(f, "fget", f)
        code = getattr(f, "__code__", None)
        if code is None:
            continue
        lines = linecache.getlines(code.co_filename)
        if not lines:
            continue
        try:
            tree = ast.parse("".join(lines))
        except SyntaxError:
            continue
        for node in ast.walk(tree):
            if (isinstance(node, ast.ClassDef) and node.name == cls.__name__
                    and node.lineno <= code.co_firstlineno <= (node.end_lineno or node.lineno)):
                start = min([d.lineno for d in node.decorator_list] + [node.lineno])
                return "".join(lines[start - 1:node.end_lineno])
    raise OSError("sin código fuente")

def _from_cells(name):
    # The definition in the notebook's own code (Pyx sends its cells): the
    # last top-level `def name` / `class name`, decorators included.
    found = None
    for code in CELLS:
        lines = code.splitlines(True)
        clean = "".join("pass\n" if l.lstrip().startswith(("%", "!")) else l for l in lines)
        try:
            tree = ast.parse(clean)
        except SyntaxError:
            continue
        for node in tree.body:
            if isinstance(node, (ast.FunctionDef, ast.AsyncFunctionDef, ast.ClassDef)) and node.name == name:
                start = min([d.lineno for d in node.decorator_list] + [node.lineno])
                found = "".join(lines[start - 1:node.end_lineno])
    if found is None:
        raise OSError("sin código fuente")
    return found

def _source(v):
    try:
        return inspect.getsource(v)
    except Exception:
        pass
    if isinstance(v, type):
        try:
            return _class_source(v)
        except Exception:
            pass
    return _from_cells(v.__name__)
def _defines(src, name):
    # Does this source define `name` at its top level (def, class, or `name = …`)?
    try:
        tree = ast.parse(src)
    except SyntaxError:
        return False
    for node in tree.body:
        if isinstance(node, (ast.FunctionDef, ast.AsyncFunctionDef, ast.ClassDef)) and node.name == name:
            return True
        if isinstance(node, (ast.Assign, ast.AnnAssign)):
            targets = node.targets if isinstance(node, ast.Assign) else [node.target]
            if any(isinstance(t, ast.Name) and t.id == name for t in targets):
                return True
    return False

def _own(v):
    # Defined by the notebook's code (or plain data) — not the environment's
    # replacement of a builtin (IPython's or Pyx's own `open`, say).
    if isinstance(v, types.FunctionType):
        return _home(v.__globals__)
    return not callable(v)

def _code_names(co):
    out = list(co.co_names)
    for c in co.co_consts:
        if isinstance(c, types.CodeType):
            out += _code_names(c)
    return out

# A function of the notebook inside a value (a lambda in a dict, a closure,
# a function without source) travels BY CODE: its bytecode (marshal, valid
# for the same Python version), defaults and captured values. Pyx rebuilds it
# over the notebook's own namespace (kernel.py _nb_load, "__pyx_rebuild__").
_REB = "__pyx_rebuild__"
def rebuild(*a):
    raise RuntimeError("solo Pyx reconstruye esta función")
rebuild.__module__ = _REB

class _Pickler(pickle.Pickler):
    def __init__(self, *a, **kw):
        super().__init__(*a, **kw)
        self.fn_names = []
    def reducer_override(self, obj):
        if isinstance(obj, types.FunctionType) and _home(obj.__globals__):
            self.fn_names += _code_names(obj.__code__)
            cl = tuple(c.cell_contents for c in obj.__closure__) if obj.__closure__ else None
            return (rebuild, (marshal.dumps(obj.__code__), obj.__name__, obj.__defaults__,
                              obj.__kwdefaults__, cl, tuple(sys.version_info[:2])))
        return NotImplemented

def _dumps(v):
    mod = types.ModuleType(_REB)
    mod.rebuild = rebuild
    had = sys.modules.get(_REB)
    sys.modules[_REB] = mod
    try:
        buf = io.BytesIO()
        p = _Pickler(buf, protocol=5)
        p.dump(v)
        return buf.getvalue(), p.fn_names
    finally:
        if had is None:
            sys.modules.pop(_REB, None)
        else:
            sys.modules[_REB] = had

# The optional extras stop at a total SIZE: the same ones every time. (They
# used to stop after 0.3 s, so which ones a snapshot held depended on how busy
# the machine was that instant.) The clock is only a safety net.
spent = 0
t_end = time.perf_counter() + 5.0
SKIP = {"In", "Out", "get_ipython", "exit", "quit", "display"}

def _src_deps(src):
    try:
        tree = ast.parse(textwrap.dedent(src))
    except SyntaxError:
        return []
    out = []
    for node in ast.walk(tree):
        if isinstance(node, ast.Name) and isinstance(node.ctx, ast.Load) and node.id not in out:
            out.append(node.id)
    return out

def _pickle_deps(b):
    # Classes and functions of __main__ a pickle refers to by name.
    if b"__main__" not in b:
        return []
    out, strs = [], []
    try:
        for op, arg, _pos in pickletools.genops(b):
            if isinstance(arg, str):
                strs.append(arg)
            if op.name == "STACK_GLOBAL" and len(strs) >= 2 and strs[-2] == "__main__":
                out.append(strs[-1])
            elif op.name in ("GLOBAL", "INST") and isinstance(arg, str) and arg.startswith("__main__ "):
                out.append(arg.split(" ", 1)[1])
    except Exception:
        pass
    return [n.split(".")[0] for n in out]

# What the document needs (and what that needs) first; the optional extras
# after, so a name both needed and extra is never cut by the extras' limits.
queue = [(n, "need") for n in NAMES]
later = [(n, "extra") for n in EXTRA]
seen = set()
k = 0
while True:
    if k >= len(queue):
        if later is None:
            break
        queue.extend(later)
        later = None
        continue
    n, role = queue[k]
    k += 1
    if n in seen or not isinstance(n, str):
        continue
    seen.add(n)
    extra = role == "extra"
    if extra and (spent > BUDGET or time.perf_counter() > t_end):
        continue
    if n not in NS:
        if role == "need" and not hasattr(builtins, n):
            res[n] = {"missing": True, "role": role}
        continue
    v = NS[n]
    item = None
    deps = []
    if isinstance(v, types.ModuleType):
        item = {"module": v.__name__}
    elif ((isinstance(v, types.FunctionType) and _home(v.__globals__))
          or (isinstance(v, type) and getattr(v, "__module__", None) == "__main__")):
        # By SOURCE when the source defines exactly this name at the top
        # (portable between Python versions); a closure, a lambda, an alias
        # or a function whose source cannot be found travels by code below.
        try:
            if isinstance(v, types.FunctionType) and v.__closure__:
                raise ValueError("closure")
            src = textwrap.dedent(_source(v))
            if not _defines(src, n):
                raise ValueError("no define el nombre")
            # A class's plain attributes as they are NOW (`Viga.E = 210e3` in
            # another cell is not in its source).
            attrs = {a: x for a, x in vars(v).items() if type(x) in (int, float, str, bool, type(None))
                     and not a.startswith("__")} if isinstance(v, type) else {}
            item = {"source": src, "hash": hashlib.blake2b((src + (repr(attrs) if attrs else "")).encode("utf-8"), digest_size=16).hexdigest()}
            if attrs:
                item["attrs"] = attrs
            deps = _src_deps(src)
        except Exception:
            item = None
    if item is None:
        try:
            if extra and sys.getsizeof(v) > LIMIT:
                continue
            b, fn_names = _dumps(v)
        except Exception as e:
            # What a function only USES is reported too (it used to vanish, and
            # the function then failed with a NameError nobody could explain)
            # — unless a builtin of that name serves (IPython's own `open`).
            if role == "need" or (role == "dep" and not hasattr(builtins, n)):
                res[n] = {"error": "%s: %s" % (type(e).__name__, e), "role": role}
            continue
        if extra and len(b) > LIMIT:
            continue
        if extra:
            spent += len(b)
        h = hashlib.blake2b(b, digest_size=16).hexdigest()
        deps = _pickle_deps(b) + fn_names
        if getattr(type(v), "__module__", None) == "__main__":
            deps.append(type(v).__name__)
        if KNOWN.get(n) == h:
            item = {"hash": h, "same": True, "type": type(v).__name__}
        else:
            f = os.path.join(OUT, "v-%s.pkl" % h)
            if not os.path.exists(f):
                with open(f, "wb") as fh:
                    fh.write(b)
            item = {"hash": h, "file": f, "type": type(v).__name__}
    deps = [d for d in deps if d != n and d in NS and d not in SKIP and not d.startswith("_")
            and not (hasattr(builtins, d) and not _own(NS[d]))]
    item["deps"] = deps
    item["role"] = role
    res[n] = item
    for d in deps:
        if d not in seen:
            queue.append((d, "extra" if extra else "dep"))
if WRITE:
    with open(os.path.join(OUT, "manifest.json"), "w", encoding="utf-8") as fh:
        json.dump(res, fh)
'''
_JUPYTER_TAKE = _NB_COLLECT

# The notebook's OTHER values ("extra": not used by the document today) are
# kept in the snapshot too when they are small, so a \py{} added later is
# served with Jupyter closed instead of running the notebook. Bounded in size
# per value and in total time, so a compile never pays for them.
# 2: items carry what they need ("deps"): a function travels with its helpers.
# 3: snapshots taken by Pyx itself before 2.1 could hold the notebook's
# functions pickled by name (see _HOMES in _NB_COLLECT), which no later run
# can load. They are not trusted: the notebook runs once more and a good
# snapshot replaces them.
_NB_FORMAT = 3
_NB_EXTRA_LIMIT = 1_000_000     # bytes per value
_NB_EXTRA_BUDGET = 16_000_000   # bytes for all of them


def _pyx_data_dir():
    """Pyx's own data folder (runtime.rs tools_dir)."""
    if os.name == "nt":
        # Not the program folder (%LOCALAPPDATA%\\Pyx): the app's data folder.
        return os.path.join(os.environ.get("LOCALAPPDATA") or os.path.expanduser("~"), "com.pyx.studio")
    base = os.environ.get("XDG_DATA_HOME") or os.path.join(os.path.expanduser("~"), ".local", "share")
    return os.path.join(base, "pyx")


def _nb_key(path):
    return os.path.normcase(os.path.abspath(path))


def _nb_dir(path):
    import hashlib
    h = hashlib.blake2b(_nb_key(path).encode("utf-8"), digest_size=10).hexdigest()
    return os.path.join(_pyx_data_dir(), "jupyter", h)


class _ZmqDealer:
    """Just enough ZeroMQ to talk to a Jupyter kernel's shell socket: ZMTP 3.0
    with the NULL mechanism (what every local Jupyter kernel uses) as a DEALER.
    Pyx needs no jupyter_client nor pyzmq in its own Python — and importing
    them cost most of a second on the first compile."""

    _GREETING = b"\xff" + b"\x00" * 8 + b"\x7f" + b"\x03\x00" + b"NULL".ljust(20, b"\x00") + b"\x00" * 32

    def __init__(self, host, port, timeout):
        import socket
        self.sock = socket.create_connection((host, port), timeout=timeout)
        try:
            # The handshake is answered by ZeroMQ's own thread, busy kernel or not.
            self.sock.settimeout(2.0)
            self.sock.setsockopt(socket.IPPROTO_TCP, socket.TCP_NODELAY, 1)
            self.sock.sendall(self._GREETING)
            peer = self._read(64)
            if peer[0] != 0xFF or peer[9] != 0x7F or peer[10] < 3 or peer[12:32].rstrip(b"\x00") != b"NULL":
                raise RuntimeError("no es un socket ZeroMQ compatible")
            self._command(b"READY", {b"Socket-Type": b"DEALER"})
            while True:
                flags, body = self._frame()
                if not flags & 4:
                    raise RuntimeError("saludo ZeroMQ inesperado")
                name = body[1:1 + body[0]]
                if name == b"READY":
                    break
                if name == b"ERROR":
                    raise RuntimeError("el kernel rechazó la conexión")
        except BaseException:
            self.close()
            raise

    def _read(self, n):
        buf = bytearray()
        while len(buf) < n:
            chunk = self.sock.recv(n - len(buf))
            if not chunk:
                raise ConnectionError("conexión cerrada")
            buf += chunk
        return bytes(buf)

    def _frame(self):
        import struct
        flags = self._read(1)[0]
        size = struct.unpack(">Q", self._read(8))[0] if flags & 2 else self._read(1)[0]
        return flags, self._read(size)

    @staticmethod
    def _head(flags, size):
        import struct
        return bytes([flags | 2]) + struct.pack(">Q", size) if size > 255 else bytes([flags, size])

    def _command(self, name, props):
        import struct
        body = bytes([len(name)]) + name + b"".join(
            bytes([len(k)]) + k + struct.pack(">I", len(v)) + v for k, v in props.items())
        self.sock.sendall(self._head(4, len(body)) + body)

    def send(self, frames):
        last = len(frames) - 1
        self.sock.sendall(b"".join(self._head(1 if i < last else 0, len(f)) + f for i, f in enumerate(frames)))

    def recv(self, timeout):
        """One whole message (its frames); commands (heartbeats) are skipped."""
        self.sock.settimeout(timeout)
        frames = []
        while True:
            flags, body = self._frame()
            if flags & 4:
                continue
            frames.append(body)
            if not flags & 1:
                return frames

    def close(self):
        try:
            self.sock.close()
        except Exception:
            pass


class _JupyterShell:
    """A Jupyter client reduced to what Pyx asks of the user's kernel: silent
    execute requests (outside the history) and their replies, signed with the
    connection file's key as the messaging protocol requires."""

    def __init__(self, conn, timeout):
        self.key = str(conn.get("key") or "").encode("utf-8")
        scheme = str(conn.get("signature_scheme") or "hmac-sha256")
        self.digest = scheme.split("-", 1)[1] if scheme.startswith("hmac-") else "sha256"
        self.session = uuid.uuid4().hex
        self.run_id = ""  # "<connection file>#<pid>:<execution count>", from the probe
        self.python = ""  # the Jupyter kernel's interpreter (sys.executable)
        self.z = _ZmqDealer(conn.get("ip") or "127.0.0.1", int(conn["shell_port"]), timeout)

    def _sign(self, parts):
        if not self.key:
            return b""
        import hashlib
        import hmac
        h = hmac.new(self.key, digestmod=getattr(hashlib, self.digest))
        for p in parts:
            h.update(p)
        return h.hexdigest().encode("ascii")

    def execute(self, code, user_expressions=None):
        import datetime
        mid = uuid.uuid4().hex
        header = json.dumps({
            "msg_id": mid, "session": self.session, "username": "pyx", "msg_type": "execute_request",
            "version": "5.3",
            "date": datetime.datetime.now(datetime.timezone.utc).isoformat().replace("+00:00", "Z"),
        }).encode("utf-8")
        parent = meta = b"{}"
        content = json.dumps({
            "code": code, "silent": True, "store_history": False, "user_expressions": user_expressions or {},
            "allow_stdin": False, "stop_on_error": False,
        }).encode("utf-8")
        self.z.send([b"<IDS|MSG>", self._sign([header, parent, meta, content]), header, parent, meta, content])
        return mid

    def reply(self, mid, timeout):
        """The reply to request `mid`, or None after `timeout` seconds."""
        import socket
        end = time.monotonic() + timeout
        while True:
            left = end - time.monotonic()
            if left <= 0:
                return None
            try:
                frames = self.z.recv(left)
            except (socket.timeout, TimeoutError):
                return None
            if b"<IDS|MSG>" not in frames:
                continue
            i = frames.index(b"<IDS|MSG>")
            parts = frames[i + 1:i + 6]
            if len(parts) < 5:
                continue
            if self.key and parts[0] != self._sign(parts[1:5]):
                continue
            parent = json.loads(parts[2].decode("utf-8") or "{}")
            if parent.get("msg_id") == mid:
                return {"parent_header": parent, "content": json.loads(parts[4].decode("utf-8") or "{}")}

    def close(self):
        self.z.close()


def _jupyter_runtime_dirs():
    """Where Jupyter writes its kernels' connection files (jupyter_core's
    rules): JUPYTER_RUNTIME_DIR or JUPYTER_DATA_DIR when set, else the
    platform's folders (VS Code's kernels land there too)."""
    if os.environ.get("JUPYTER_RUNTIME_DIR"):
        return [os.environ["JUPYTER_RUNTIME_DIR"]]
    if os.environ.get("JUPYTER_DATA_DIR"):
        return [os.path.join(os.environ["JUPYTER_DATA_DIR"], "runtime")]
    home = os.path.expanduser("~")
    if os.name == "nt":
        out = [os.path.join(os.environ.get("APPDATA") or os.path.join(home, "AppData", "Roaming"), "jupyter", "runtime"),
               os.path.join(os.environ.get("LOCALAPPDATA") or os.path.join(home, "AppData", "Local"), "Jupyter", "runtime")]
    else:
        out = [os.path.join(os.environ.get("XDG_DATA_HOME") or os.path.join(home, ".local", "share"), "jupyter", "runtime")]
        if os.environ.get("XDG_RUNTIME_DIR"):
            out.append(os.path.join(os.environ["XDG_RUNTIME_DIR"], "jupyter"))
    return out


_DEAD_KERNELS = {}  # connection file -> its mtime when its port was found closed
_SLOW_KERNELS = {}  # connection file (new, port not answering yet) -> monotonic time of its next probe


def _live_connection_files(files):
    """The connection files whose shell port accepts a connection, all probed
    AT ONCE. Jupyter leaves a file behind for every kernel it ever started
    (169 of them on one machine): connecting to each in turn cost 50 ms apiece
    — ten seconds per compile — on Windows, where a closed port is not refused
    at once. A file found dead is not probed again while it is unchanged."""
    import select
    import socket
    pending = {}
    for path in files:
        try:
            mt = os.path.getmtime(path)
        except OSError:
            continue
        if _DEAD_KERNELS.get(path) == mt:
            continue
        if _SLOW_KERNELS.get(path, 0) > time.monotonic():
            # A new file whose port did not answer a moment ago: asked again
            # every few seconds, not on every compile (each try costs 250 ms).
            _JUPYTER_LAST["unsure"] = True
            continue
        try:
            with open(path, encoding="utf-8") as fh:
                conn = json.load(fh)
            if (conn.get("transport") or "tcp") != "tcp":
                continue
            s = socket.socket(socket.AF_INET6 if ":" in (conn.get("ip") or "") else socket.AF_INET)
            s.setblocking(False)
            s.connect_ex((conn.get("ip") or "127.0.0.1", int(conn["shell_port"])))
            pending[s] = (path, mt)
        except Exception:
            continue
    alive = set()
    end = time.monotonic() + 0.25
    while pending and time.monotonic() < end:
        socks = list(pending)
        try:
            _r, w, x = select.select([], socks, socks, max(0.0, end - time.monotonic()))
        except (OSError, ValueError):
            break
        if not w and not x:
            break
        for s in set(w) | set(x):
            path, mt = pending.pop(s)
            ok = s.getsockopt(socket.SOL_SOCKET, socket.SO_ERROR) == 0 and s not in x
            (alive.add(path) if ok else _DEAD_KERNELS.__setitem__(path, mt))
            if ok and time.time() - mt < 60:
                # Just started: it may not know yet which notebook it serves.
                _JUPYTER_LAST["unsure"] = True
            s.close()
    for s, (path, mt) in pending.items():
        # No answer in 250 ms: a port nobody listens on (Windows retries the
        # refusal for a second). Remembered as dead — unless the file is
        # brand new, a kernel that may still be starting.
        if time.time() - mt > 60:
            _DEAD_KERNELS[path] = mt
        else:
            _JUPYTER_LAST["unsure"] = True
            _SLOW_KERNELS[path] = time.monotonic() + 3.0
        s.close()
    return [p for p in files if p in alive]


def _jupyter_find(nb):
    """The live Jupyter kernel running notebook `nb`: (client, label) or
    (None, why). The user's kernels are found through Jupyter's runtime
    folder; a dead one (a leftover connection file) is skipped in a few
    milliseconds by its closed port, a busy one after a short wait. Nothing
    runs in them: the question is a silent user expression."""
    key = _nb_key(nb)
    folder = os.path.normcase(os.path.dirname(key))
    _JUPYTER_LAST.update(busy=False, unsure=False, error="")
    files = []
    for rt in _jupyter_runtime_dirs():
        try:
            files += [os.path.join(rt, f) for f in os.listdir(rt) if f.startswith("kernel-") and f.endswith(".json")]
        except OSError:
            pass
    if not files:
        return None, "Jupyter no está abierto"

    def mtime(p):
        try:
            return os.path.getmtime(p)
        except OSError:
            return 0
    files.sort(key=mtime, reverse=True)
    files = _live_connection_files(files)
    if not files:
        return None, "Jupyter no está abierto"
    seen = _JUPYTER_SEEN.get(key)
    if seen in files:
        files.remove(seen)
        files.insert(0, seen)
    by_cwd, busy = [], False
    for path in files:
        client = None
        try:
            with open(path, encoding="utf-8") as fh:
                conn = json.load(fh)
            if (conn.get("transport") or "tcp") != "tcp":
                continue
            client = _JupyterShell(conn, 0.05)  # a kernel that is gone refuses at once
            mid = client.execute("", {"p": _JUPYTER_PROBE, "n": _JUPYTER_COUNT,
                                      "x": "__import__('sys').executable"})
            # A kernel in the middle of a long cell does not answer: the first
            # time that costs 1.5 s, and it is then remembered as busy — every
            # compile of the next seconds asks it with a short wait instead of
            # paying the 1.5 s again (live mode compiles on every pause).
            until = _BUSY_KERNELS.get(path)
            reply = client.reply(mid, 0.2 if until and time.monotonic() < until else 1.5)
            if reply is None:
                busy = True
                _JUPYTER_LAST["busy"] = True
                _BUSY_KERNELS[path] = time.monotonic() + 10.0
                client.close()
                continue
            _BUSY_KERNELS.pop(path, None)
            data = ((reply.get("content") or {}).get("user_expressions") or {}).get("p") or {}
            text = ast.literal_eval((data.get("data") or {}).get("text/plain", "''"))
            served, _sep, cwd = str(text).partition(chr(10))
            if not served:
                # A kernel that does not say (yet) which notebook it runs — VS
                # Code tells it on the first cell — may turn out to be this
                # one's at any moment, and no file changes when it does: the
                # app must keep asking.
                _JUPYTER_LAST["unsure"] = True
            ran =((reply.get("content") or {}).get("user_expressions") or {}).get("n") or {}
            if ran.get("status") == "ok":
                client.run_id = "%s#%s" % (path, (ran.get("data") or {}).get("text/plain", ""))
            exe = ((reply.get("content") or {}).get("user_expressions") or {}).get("x") or {}
            if exe.get("status") == "ok":
                try:
                    client.python = str(ast.literal_eval((exe.get("data") or {}).get("text/plain", "''")))
                except Exception:
                    client.python = ""
        except Exception as e:
            # Not this notebook's kernel as far as anyone can tell — but said
            # (it used to be skipped in silence): the log shows it when the
            # notebook then turns out "not open in Jupyter".
            _JUPYTER_LAST["unsure"] = True
            _JUPYTER_LAST["error"] = "%s: %s" % (type(e).__name__, _safe_str(e))
            if client is not None:
                client.close()
            continue
        served_n = os.path.normcase(served.replace("/", os.sep)) if served else ""
        if served_n and (served_n == key or (not os.path.isabs(served) and key.endswith(os.sep + served_n))):
            for other, _p in by_cwd:
                other.close()
            _JUPYTER_SEEN[key] = path
            return client, "VS Code" if os.path.basename(path).startswith("kernel-v") else "Jupyter"
        if not served and os.path.normcase(cwd) == folder:
            by_cwd.append((client, path))
        else:
            client.close()
    if len(by_cwd) == 1:
        _JUPYTER_SEEN[key] = by_cwd[0][1]
        return by_cwd[0][0], "Jupyter"
    for other, _p in by_cwd:
        other.close()
    if not busy and _JUPYTER_LAST["error"]:
        return None, "no se pudo preguntar a un kernel de Jupyter (%s)" % _JUPYTER_LAST["error"]
    return None, ("su kernel de Jupyter está ocupado" if busy
                  else "no está abierto en Jupyter")


