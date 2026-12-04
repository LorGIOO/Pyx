"""A Pyx graph (.tikz) from Python: ``from pyx import grafico``.

    g = grafico("graficos/abaco.tikz")
    g.y(3.2)                 # y of every curve at x = 3.2   {nombre: y}
    g.y(3.2, "curva1")       # one curve
    g.y(3.2, p=125)          # the abacus: the family at a parameter not drawn
    g.valor(3.2, p=125)      # (y, uncertainty)
    g.x(40, "curva1")        # every x where a curve reaches y = 40
    g.curvas                 # names, parameters and number of points

The same arithmetic as the app (js/graph/graph-math.js): series read with a
monotone cubic in the axes' scale (log10 where an axis is logarithmic), the
family interpolated across the parameter with a not-a-knot cubic spline
through every curve (a parabola with three, a straight line with two),
nothing extrapolated unless asked. Functions of the graph are evaluated
from their expression.

Pure Python — no numpy needed. A value of a traced curve carries its
uncertainty: the curve's own (calibration, pixel, stroke) and, between the
curves of a family, how much a straight and a curved interpolation differ.
"""

import json
import math
import os
import re

__all__ = ["grafico", "Grafico"]


def _read(path):
    with open(path, encoding="utf-8") as f:
        text = f.read()
    meta = "".join(l[len("%#pyxgraph "):] for l in text.splitlines() if l.startswith("%#pyxgraph "))
    if not meta:
        raise ValueError(f"{path} no es un gráfico de Pyx (no tiene líneas %#pyxgraph).")
    return json.loads(meta)


def _upper(xs, x):
    lo, hi = 0, len(xs)
    while lo < hi:
        m = (lo + hi) // 2
        if xs[m] <= x:
            lo = m + 1
        else:
            hi = m
    return lo


def _linear(xs, ys):
    def f(x):
        n = len(xs)
        if n == 0 or not (xs[0] <= x <= xs[-1]):
            return math.nan
        if n == 1:
            return ys[0]
        i = max(0, min(n - 2, _upper(xs, x) - 1))
        t = (x - xs[i]) / ((xs[i + 1] - xs[i]) or 1)
        return ys[i] + t * (ys[i + 1] - ys[i])
    return f


def _monotone(xs, ys):
    n = len(xs)
    if n < 3:
        return _linear(xs, ys)
    d = [(ys[i + 1] - ys[i]) / (xs[i + 1] - xs[i]) for i in range(n - 1)]
    m = [0.0] * n
    m[0], m[-1] = d[0], d[-1]
    for i in range(1, n - 1):
        m[i] = 0.0 if d[i - 1] * d[i] <= 0 else (d[i - 1] + d[i]) / 2
    for i in range(n - 1):
        if d[i] == 0:
            m[i] = m[i + 1] = 0.0
            continue
        a, b = m[i] / d[i], m[i + 1] / d[i]
        s = a * a + b * b
        if s > 9:
            t = 3 / math.sqrt(s)
            m[i], m[i + 1] = t * a * d[i], t * b * d[i]

    def f(x):
        if not (xs[0] <= x <= xs[-1]):
            return math.nan
        i = max(0, min(n - 2, _upper(xs, x) - 1))
        h = xs[i + 1] - xs[i]
        t = (x - xs[i]) / h
        h00, h10 = 2 * t**3 - 3 * t**2 + 1, t**3 - 2 * t**2 + t
        h01, h11 = -2 * t**3 + 3 * t**2, t**3 - t**2
        return h00 * ys[i] + h10 * h * m[i] + h01 * ys[i + 1] + h11 * h * m[i + 1]
    return f


def _solve(A, b):
    n = len(b)
    M = [row[:] + [b[i]] for i, row in enumerate(A)]
    for c in range(n):
        p = max(range(c, n), key=lambda r: abs(M[r][c]))
        M[c], M[p] = M[p], M[c]
        if abs(M[c][c]) < 1e-300:
            return None
        for r in range(n):
            if r != c:
                f = M[r][c] / M[c][c]
                for k in range(c, n + 1):
                    M[r][k] -= f * M[c][k]
    return [M[i][n] / M[i][i] for i in range(n)]


def _not_a_knot(xs, ys):
    n = len(xs)
    if n < 3:
        return _linear(xs, ys)
    if n == 3:
        (x0, x1, x2), (y0, y1, y2) = xs, ys

        def f3(x):
            if not (x0 <= x <= x2):
                return math.nan
            return (y0 * (x - x1) * (x - x2) / ((x0 - x1) * (x0 - x2))
                    + y1 * (x - x0) * (x - x2) / ((x1 - x0) * (x1 - x2))
                    + y2 * (x - x0) * (x - x1) / ((x2 - x0) * (x2 - x1)))
        return f3
    h = [xs[i + 1] - xs[i] for i in range(n - 1)]
    d = [(ys[i + 1] - ys[i]) / h[i] for i in range(n - 1)]
    A = [[0.0] * n for _ in range(n)]
    r = [0.0] * n
    A[0][0], A[0][1], A[0][2] = h[1], -(h[0] + h[1]), h[0]
    for i in range(1, n - 1):
        A[i][i - 1], A[i][i], A[i][i + 1] = h[i - 1], 2 * (h[i - 1] + h[i]), h[i]
        r[i] = 6 * (d[i] - d[i - 1])
    A[n - 1][n - 3], A[n - 1][n - 2], A[n - 1][n - 1] = h[n - 2], -(h[n - 3] + h[n - 2]), h[n - 3]
    M = _solve(A, r)

    def f(x):
        if not (xs[0] <= x <= xs[-1]):
            return math.nan
        i = max(0, min(n - 2, _upper(xs, x) - 1))
        a, b, hi = xs[i + 1] - x, x - xs[i], h[i]
        return ((M[i] * a**3 + M[i + 1] * b**3) / (6 * hi)
                + (ys[i] / hi - M[i] * hi / 6) * a + (ys[i + 1] / hi - M[i + 1] * hi / 6) * b)
    return f


_FUNCS = {
    "sin": math.sin, "cos": math.cos, "tan": math.tan,
    "sec": lambda x: 1 / math.cos(x), "csc": lambda x: 1 / math.sin(x), "cot": lambda x: 1 / math.tan(x),
    "asin": math.asin, "acos": math.acos, "atan": math.atan, "atan2": math.atan2,
    "sinh": math.sinh, "cosh": math.cosh, "tanh": math.tanh, "asinh": math.asinh, "acosh": math.acosh, "atanh": math.atanh,
    "exp": math.exp, "ln": math.log, "log10": math.log10, "log2": math.log2,
    # log(x) is base 10 (as on a calculator); log(b, x) any base
    "log": lambda a, b=None: math.log10(a) if b is None else math.log(b) / math.log(a),
    "sqrt": math.sqrt, "cbrt": lambda x: math.copysign(abs(x) ** (1 / 3), x), "abs": abs,
    "floor": math.floor, "ceil": math.ceil,
    "round": lambda x, n=None: round(x) if n is None else round(x, int(n)),
    "sign": lambda x: (x > 0) - (x < 0), "min": min, "max": max, "hypot": math.hypot,
    "mod": lambda a, b: a % b, "pow": pow,
    "if": lambda c, a, b=math.nan: a if c else b,
}
_CONSTS = {"pi": math.pi, "π": math.pi, "e": math.e}
_TOKEN = re.compile(r"\s+|(?P<num>(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?)"
                    r"|(?P<id>[A-Za-z_\u00C0-\u024F\u0370-\u03FF][A-Za-z0-9_\u00C0-\u024F\u0370-\u03FF]*'*)"
                    r"|(?P<op><=|>=|==|!=|&&|\|\||[-+*/^(),<>!·×÷²³])")


def _py_expr(expr, names, user=()):
    """A graph expression (GeoGebra-like, as in graph-math.js) → Python.

    2x, m x, mx (m and x known), 2(x+1), (a)(b) multiply; ^ is a power;
    log(x) is base 10. Names are written as _v["name"], functions as
    _f["name"](…), so any letter (θ, π) and the word «if» work."""
    known = set(names)
    user = set(user)
    toks, i, s = [], 0, str(expr)
    while i < len(s):
        m = _TOKEN.match(s, i)
        if not m:
            raise ValueError(f"Carácter no válido: «{s[i]}»")
        i = m.end()
        if m.group("num"):
            toks.append(("num", m.group("num")))
        elif m.group("id"):
            toks.append(("id", m.group("id")))
        elif m.group("op"):
            v = {"·": "*", "×": "*", "÷": "/"}.get(m.group("op"), m.group("op"))
            if v in ("²", "³"):
                toks += [("op", "^"), ("num", "2" if v == "²" else "3")]
            else:
                toks.append(("op", v))
    # «mx» → m·x when its pieces are known and «mx» is not
    flat = []
    for t, v in toks:
        if t == "id" and v not in known and v not in _FUNCS and v not in _CONSTS and v not in user and len(v) > 1 and not v.endswith("'"):
            parts, rest = [], v
            while rest:
                hit = next((rest[:k] for k in range(len(rest), 0, -1) if rest[:k] in known or rest[:k] in _CONSTS), None)
                if not hit:
                    parts = []
                    break
                parts.append(hit)
                rest = rest[len(hit):]
            if len(parts) > 1:
                for k, q in enumerate(parts):
                    if k:
                        flat.append(("op", "*"))
                    flat.append(("id", q))
                continue
        flat.append((t, v))
    # implicit multiplication
    out = []
    for k, (t, v) in enumerate(flat):
        if k:
            pt, pv = flat[k - 1]
            ends = pt == "num" or (pt == "id" and pv not in _FUNCS and pv not in user) or (pt, pv) == ("op", ")")
            starts = t in ("num", "id") or (t, v) == ("op", "(")
            if ends and starts and not (pt == "num" and t == "num"):
                out.append("*")
        nxt = flat[k + 1] if k + 1 < len(flat) else None
        if t == "num":
            out.append(v)
        elif t == "id":
            call = nxt == ("op", "(")
            if call and v in _FUNCS and v not in known:
                out.append(f"_f[{v!r}]")
            elif call and v in user:
                out.append(f"_u[{v!r}]")
            elif v in known:
                out.append(f"_v[{v!r}]")
            elif v in _CONSTS:
                out.append(repr(_CONSTS[v]))
            else:
                raise NameError(f"«{v}» no es una variable del gráfico")
        else:
            out.append({"^": "**", "&&": " and ", "||": " or ", "!": " not "}.get(v, v))
    return " ".join(out)


class Grafico:
    """A Pyx graph read from its .tikz file (see the module's doc)."""

    def __init__(self, path):
        self.path = path
        self.model = _read(path)
        ax = self.model.get("axes", {})
        self.logx = ax.get("xmode") == "log"
        self.logy = ax.get("ymode") == "log"
        self.family = (self.model.get("family") or {}).get("name") or "p"
        self.logp = bool((self.model.get("family") or {}).get("log"))
        env = {k: float(v.get("value", 0)) for k, v in (self.model.get("vars") or {}).items()}
        self._curves = []
        for o in self.model.get("objects", []):
            if o.get("visible") is False:
                continue
            if o.get("kind") == "data" and o.get("points"):
                self._curves.append((o, self._series(o)))
            elif o.get("kind") == "function" and o.get("expr"):
                self._curves.append((o, self._function(o, env)))

    def _series(self, o):
        lx = (lambda v: math.log10(v)) if self.logx else (lambda v: v)
        ly = (lambda v: math.log10(v)) if self.logy else (lambda v: v)
        pts = sorted((lx(float(x)), ly(float(y))) for x, y in o["points"]
                     if (not self.logx or x > 0) and (not self.logy or y > 0))
        xs, ys = [], []
        for x, y in pts:
            if xs and x == xs[-1]:
                ys[-1] = (ys[-1] + y) / 2
                continue
            xs.append(x)
            ys.append(y)
        method = o.get("interp") or "linear"
        g = _not_a_knot(xs, ys) if method == "spline" else _monotone(xs, ys) if method == "monotone" else _linear(xs, ys)

        def f(x):
            v = g(math.log10(x) if self.logx else x)
            return 10 ** v if self.logy and not math.isnan(v) else v
        return f

    def _function(self, o, env):
        local = dict(env)
        if o.get("param") is not None:
            local[self.family] = float(o["param"])
        users = {q.get("name"): q for q in self.model.get("objects", []) if q.get("kind") == "function" and q.get("name") and q is not o}
        code = compile(_py_expr(o["expr"], list(local) + ["x"], users), "<grafico>", "eval")
        lo, hi = (o.get("domain") or [-math.inf, math.inf])

        def f(x):
            if x < lo or x > hi:
                return math.nan
            try:
                return float(eval(code, {"__builtins__": {}}, {"_f": _FUNCS, "_v": {**local, "x": x}, "_u": self._user(users, env)}))
            except Exception:
                return math.nan
        return f

    def _user(self, users, env):
        """The graph's other functions, callable from an expression (g(x) = f(x) + 1)."""
        cache = self.__dict__.setdefault("_ucache", {})
        out = {}
        for name, q in users.items():
            if name not in cache:
                cache[name] = math.nan  # a function that calls itself gives nan, not a loop
                try:
                    cache[name] = self._function(q, env)
                except Exception:
                    cache[name] = lambda x: math.nan
            fn = cache[name]
            out[name] = fn if callable(fn) else (lambda x: math.nan)
        return out

    @property
    def curvas(self):
        return [{"nombre": o.get("name"), "parametro": o.get("param"), "puntos": len(o.get("points") or []), "calcada": (o.get("source") or {}).get("type") == "trace"} for o, _ in self._curves]

    def _find(self, curva):
        for o, f in self._curves:
            if o.get("name") == curva:
                return o, f
        raise KeyError(f"No hay ninguna curva «{curva}». Curvas: {[o.get('name') for o, _ in self._curves]}")

    def valor(self, x, curva=None, p=None, extrapolar=False):
        """(y, incertidumbre) at x: on one curve, or on the family at p."""
        if p is not None:
            fam = [(float(o["param"]), f, o) for o, f in self._curves if o.get("param") is not None]
            rows = sorted(((pp, f(x), o) for pp, f, o in fam if not math.isnan(f(x))), key=lambda r: r[0])
            if not rows:
                raise ValueError("Ninguna curva de la familia llega a ese x.")
            lp = (lambda v: math.log10(v)) if self.logp else (lambda v: v)
            ly = (lambda v: math.log10(v)) if self.logy else (lambda v: v)
            iy = (lambda v: 10 ** v) if self.logy else (lambda v: v)
            ps, ys = [lp(r[0]) for r in rows], [ly(r[1]) for r in rows]
            u = lp(p)
            sig = max([(r[2].get("sigma") or {}).get("y", 0) or 0 for r in rows] + [0])
            for pp, yy, _ in rows:
                if pp == p:
                    return yy, sig
            if u < ps[0] or u > ps[-1]:
                if not extrapolar:
                    raise ValueError(f"El parámetro {p} queda fuera de las curvas dibujadas ({rows[0][0]} a {rows[-1][0]}): no se extrapola (extrapolar=True para hacerlo).")
                k = 0 if u < ps[0] else len(ps) - 2
                yv = ys[k] + (ys[k + 1] - ys[k]) * (u - ps[k]) / (ps[k + 1] - ps[k])
                return iy(yv), sig
            if len(rows) == 1:
                raise ValueError("Con una sola curva no se puede interpolar el parámetro.")
            lin = _linear(ps, ys)(u)
            spl = _not_a_knot(ps, ys)(u) if len(rows) >= 3 else lin
            return iy(spl), math.hypot(sig, abs(iy(spl) - iy(lin)))
        if curva is None:
            raise ValueError("Indica la curva (o p para la familia).")
        o, f = self._find(curva)
        y = f(x)
        s = o.get("sigma") or {}
        return y, math.hypot(s.get("y", 0) or 0, 0)

    def y(self, x, curva=None, p=None, extrapolar=False):
        """y at x: {curve: y} for every curve, or one curve's, or the family's at p."""
        if p is not None or curva is not None:
            return self.valor(x, curva, p, extrapolar)[0]
        return {o.get("name"): f(x) for o, f in self._curves}

    def x(self, y0, curva):
        """Every x where a curve reaches y0 (read on the same curve as y())."""
        o, f = self._find(curva)
        if o.get("points"):
            xs = [float(q[0]) for q in o["points"]]
            lo, hi = min(xs), max(xs)
        else:
            ax = self.model.get("axes", {})
            lo, hi = float(ax.get("xmin", -10)), float(ax.get("xmax", 10))
            dom = o.get("domain") or []
            if len(dom) == 2:
                lo, hi = max(lo, float(dom[0])), min(hi, float(dom[1]))
        # sample in the x axis' scale, then bisect each crossing
        if self.logx and lo > 0:
            at = lambda k, n: 10 ** (math.log10(lo) + (math.log10(hi) - math.log10(lo)) * k / n)
        else:
            at = lambda k, n: lo + (hi - lo) * k / n
        out, n, prev = [], 4000, None
        for k in range(n + 1):
            xx = at(k, n)
            v = f(xx) - y0
            if math.isnan(v):
                prev = None
                continue
            if v == 0:
                out.append(xx)
            elif prev is not None and prev[1] != 0 and (v < 0) != (prev[1] < 0):
                a, b = prev[0], xx
                for _ in range(80):
                    m = (a + b) / 2
                    if (f(m) - y0 < 0) == (f(a) - y0 < 0):
                        a = m
                    else:
                        b = m
                out.append((a + b) / 2)
            prev = (xx, v)
        return out

    def __call__(self, x, curva=None, p=None):
        """g(3.2, "curva1"), g(3.2, p=125); a number as 2nd argument is p."""
        if isinstance(curva, (int, float)):
            curva, p = None, curva
        return self.y(x, curva=curva, p=p)

    def __repr__(self):
        return f"Grafico({self.path!r}: {', '.join(str(c['nombre']) for c in self.curvas)})"


def grafico(path):
    """A Pyx graph (.tikz) to query from Python (relative to the document's folder)."""
    p = path if os.path.isabs(path) else os.path.join(os.getcwd(), path)
    return Grafico(p)
