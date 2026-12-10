# Recetas Pyx

Todas las recetas son **código principal** (celdas + cuerpo): se pegan dentro del documento,
sin preámbulo. Están compiladas juntas en un mismo documento con el kernel y el motor reales
(por eso cada una usa **nombres con sufijo propio**: comparten espacio de nombres sin pisarse).
Paquetes LaTeX que usan, por si la plantilla no los carga: `siunitx` (`\qty`, `\num`),
`booktabs` (`\toprule`), `xcolor` (`\textcolor`), `amsmath` (`bmatrix`, `\text`), `pdfpages`
(`\includepdf`), `graphicx`. Se mencionan en una línea, nunca se escriben en la respuesta.

Índice: 1 cálculo básico · 2 CUMPLE/NO CUMPLE · 3 varias ramas · 4 handcalcs · 5 pint ·
6 tabla desde DataFrame · 7 tabla a mano · 8 figura · 9 Excel/CSV · 10 cálculo iterativo ·
11 matrices · 12 sympy · 13 capítulos · 14 planos en PDF.

---

## 1. Cálculo básico con valores en el texto

```latex
%#python
# Viga biapoyada con carga uniforme
L_v = 6.0                  # luz (m)
q_v = 12.5                 # carga uniforme (kN/m)
M_v = q_v * L_v**2 / 8     # momento máximo (kN·m)
V_v = q_v * L_v / 2        # cortante máximo (kN)
%#end

Para una luz de \qty{\py{L_v}}{\metre} y una carga de \qty{\py{q_v}}{\kilo\newton\per\metre},
el momento máximo en el centro del vano es
\[
  M_{\max} = \frac{q L^2}{8} = \qty{\py{f"{M_v:.2f}"}}{\kilo\newton\metre}
\]
y el cortante en los apoyos, $V_{\max} = \py{f"{V_v:.1f}"}$~kN.
```

- `\py{L_v}` imprime `6` (sin ceros sobrantes); `\py{f"{M_v:.2f}"}` fija **2 decimales**
  (`56.25`). `round(x, 2)` redondea pero no fuerza ceros (`37.5`, no `37.50`).
- Coma decimal o separador de miles: lo decide la configuración de siunitx de la plantilla;
  no añadas `\sisetup` en la respuesta.

## 2. Comprobación CUMPLE / NO CUMPLE

```latex
%#python
# Flexión en una viga de madera C24
b_m = 0.15                 # ancho (m)
h_m = 0.30                 # canto (m)
M_ed_m = 20.0              # momento de cálculo (kN·m)
f_mk = 24.0                # resistencia característica a flexión (MPa)
k_mod = 0.8                # factor de modificación
gamma_M = 1.3              # coeficiente parcial del material
f_md = k_mod * f_mk / gamma_M          # resistencia de cálculo (MPa)
W_m = b_m * h_m**2 / 6                 # módulo resistente (m³)
sigma_md = M_ed_m / W_m / 1000         # tensión de cálculo (kN/m² → MPa)
eta_m = sigma_md / f_md                # aprovechamiento (-)
%#end

La tensión de flexión es $\sigma_{m,d} = \py{f"{sigma_md:.2f}"}$~MPa frente a una
resistencia de cálculo $f_{m,d} = \py{f"{f_md:.2f}"}$~MPa (aprovechamiento del
\py{f"{eta_m:.1%}"}), por lo que la sección
\pyif{eta_m <= 1}{\textbf{CUMPLE}}{\textbf{\textcolor{red}{NO CUMPLE}}}.
```

- `f"{eta_m:.1%}"` da `60.2%`; Pyx escapa solo el `%` en cadenas de una línea → `60.2\%`.
- La condición se evalúa con el valor final de `eta_m`: si se cambia un dato, el texto cambia
  solo al recompilar.

## 3. Texto con varias ramas (`\pyif` anidado)

```latex
%#python
import math
g_fr = 9.81                            # gravedad (m/s²)
Q_fr = 3.2                             # caudal (m³/s)
b_fr = 2.0                             # ancho del canal rectangular (m)
y_fr = 0.65                            # calado (m)
v_fr = Q_fr / (b_fr * y_fr)            # velocidad media (m/s)
Fr = v_fr / math.sqrt(g_fr * y_fr)     # número de Froude (-)
%#end

Con $v = \py{f"{v_fr:.2f}"}$~m/s el número de Froude vale $\mathrm{Fr} = \py{f"{Fr:.2f}"}$,
de modo que el régimen es
\pyif{Fr < 0.95}{subcrítico (lento)}{\pyif{Fr <= 1.05}{crítico, una situación inestable que
conviene evitar}{supercrítico (rápido)}}.
```

## 4. handcalcs: el desarrollo del cálculo en el PDF

```latex
%#python
import handcalcs.render
%#end

Datos de la sección:

%#python
%%render params
b_hc = 0.30    # ancho, m
h_hc = 0.50    # canto, m
%#end

Propiedades geométricas:

%#python
%%render 4
A_hc = b_hc * h_hc
I_hc = b_hc * h_hc**3 / 12
W_hc = I_hc / (h_hc / 2)
%#end

El módulo resistente es $W = \py{round(W_hc, 5)}$~m$^3$.
```

- Cada celda `%%render` se sustituye en el PDF por su bloque `aligned` (fórmula, sustitución y
  resultado). El `import handcalcs.render` va antes (aquí, en su propia celda).
- `params` pone los datos en columnas; `%%render 4` = 4 cifras decimales.
- Una asignación por línea; nada de bucles ni funciones de varias líneas dentro del `%%render`.
- Los nombres con `_` salen con subíndice (`b_hc` → $b_{hc}$): elige nombres que se lean bien.
- handcalcs pone el comentario entre paréntesis: escribe `# ancho, m`, no `# ancho (m)` (saldría
  «(ancho (m))»).

## 5. Unidades con pint

```latex
%#python
import pint
ureg = pint.UnitRegistry()             # UN solo registro en todo el documento
Q_ = ureg.Quantity
rho_w = Q_(1000, "kg/m**3")            # densidad del agua
g_w = Q_(9.81, "m/s**2")               # gravedad
h_w = Q_(3.5, "m")                     # altura de agua
b_w = Q_(1.0, "m")                     # ancho de cálculo
E_w = (0.5 * rho_w * g_w * h_w**2 * b_w).to("kN")   # empuje hidrostático
z_w = (h_w / 3).to("m")                              # punto de aplicación desde la base
%#end

El empuje hidrostático por metro de muro es $E = \py{round(E_w, 2)}$, aplicado a
\qty{\py{round(z_w.m, 3)}}{\metre} de la base. Con siunitx:
\qty{\py{round(E_w.m, 2)}}{\kilo\newton}.
```

- `\py{cantidad}` ya sale tipografiada (`60.09 kN`). Dentro de `\qty{}`/`\num{}` pasa la
  magnitud pura: `.m` (o `.to("kN").m`).
- No mezcles cantidades de dos `UnitRegistry` distintos (error de pint): créalo una vez.

## 6. Tabla desde un DataFrame

```latex
%#python
import pandas as pd
df_cg = pd.DataFrame({
    "Planta": ["Baja", "Primera", "Cubierta"],
    "Superficie (m$^2$)": [120.0, 118.5, 118.5],
    "Carga (kN/m$^2$)": [7.5, 6.0, 4.2],
})
df_cg["Total (kN)"] = df_cg["Superficie (m$^2$)"] * df_cg["Carga (kN/m$^2$)"]
total_cg = df_cg["Total (kN)"].sum()
# tabular con booktabs: 1 decimal en todos los números y columnas numéricas a la derecha
tabla_cg = df_cg.to_latex(index=False, float_format="%.1f", column_format="lrrr")
%#end

\begin{table}[htbp]
  \centering
  \caption{Cargas por planta}
  \label{tab:cargas}
  \py{tabla_cg}
\end{table}

La carga total transmitida a la cimentación es \qty{\py{round(total_cg, 1)}}{\kilo\newton}
(tabla~\ref{tab:cargas}).
```

- pandas **no escapa** los nombres de columna: escríbelos ya en LaTeX (`m$^2$`) y evita `_`,
  `%`, `&` sin escapar.
- Sin `float_format` pandas imprime 6 decimales (`120.000000`). Decimales distintos por
  columna: `formatters={"Total (kN)": "{:.0f}".format}`.
- Atajo: `from pyx import tabletex` y `tabla = tabletex(df, caption=…, label=…)` en la celda
  genera el `table` entero, pero no permite alinear columnas y su `prec` son **cifras
  significativas**, no decimales.

## 7. Tabla construida a mano (control total)

```latex
%#python
# Comprobación de momentos por tramo
tramos_t = [("A-B", 4.50, 38.2, 45.0), ("B-C", 6.00, 51.7, 45.0), ("C-D", 3.20, 22.9, 45.0)]
filas_t = []
for nombre_t, L_t, Med_t, Mrd_t in tramos_t:     # variables de bucle con sufijo: no pisan L, M…
    estado_t = (r"\textcolor{green!50!black}{Cumple}" if Med_t <= Mrd_t
                else r"\textcolor{red}{No cumple}")
    filas_t.append(rf"{nombre_t} & {L_t:.2f} & {Med_t:.1f} & {Mrd_t:.1f} & {estado_t} \\")
tabla_tramos = "\n".join([
    r"\begin{tabular}{lrrrl}",
    r"\toprule",
    r"Tramo & $L$ (m) & $M_{Ed}$ (kN$\cdot$m) & $M_{Rd}$ (kN$\cdot$m) & Estado \\",
    r"\midrule",
    *filas_t,
    r"\bottomrule",
    r"\end{tabular}",
])
n_fallos_t = sum(1 for t in tramos_t if t[2] > t[3])
%#end

\begin{table}[htbp]
  \centering
  \caption{Comprobación de momentos por tramo}
  \label{tab:tramos}
  \py{tabla_tramos}
\end{table}

\pyif{n_fallos_t == 0}{Todos los tramos cumplen.}{Hay \py{n_fallos_t} tramo(s) que no
cumplen y deben redimensionarse.}
```

- Cadenas LaTeX siempre `r"…"`/`rf"…"`. En `rf"…"` las llaves de LaTeX se duplican
  (`rf"\textbf{{{x}}}"`); `\\` al final de fila funciona tal cual en una cadena *raw*.
- Una cadena **multilínea** se inserta cruda: un `%` dentro comentaría el resto de la línea
  (escribe `\%`).

## 8. Figura con matplotlib

```latex
%#python
import numpy as np
import matplotlib.pyplot as plt
from pyx import figtex
L_f = 6.0                              # luz (m)
q_f = 12.5                             # carga (kN/m)
x_f = np.linspace(0, L_f, 200)
M_f = q_f * x_f * (L_f - x_f) / 2      # ley de momentos (kN·m)
fig_f, ax_f = plt.subplots(figsize=(6, 2.8))
ax_f.plot(x_f, M_f, color="C0")
ax_f.fill_between(x_f, M_f, alpha=0.15)
ax_f.invert_yaxis()                    # momentos positivos hacia abajo
ax_f.set_xlabel("x (m)")
ax_f.set_ylabel("M (kN·m)")
ax_f.grid(alpha=0.3)
fig_momentos = figtex("ley_momentos", caption="Ley de momentos flectores",
                      label="fig:momentos", width=0.75)
%#end

La figura~\ref{fig:momentos} muestra la ley de momentos, con un máximo de
\py{f"{M_f.max():.2f}"}~kN$\cdot$m en el centro del vano.

\py{fig_momentos}
```

- `figtex`/`figure` se llaman **en la celda que dibuja** y su resultado se guarda en una
  variable. `\py{figtex(...)}` en el texto da una imagen **en blanco** (al evaluarse ya no hay
  figura abierta).
- Variante con control del entorno: `ruta_f = figure("ley_momentos", dpi=200)` en la celda y
  `\includegraphics[width=0.6\linewidth]{\py{ruta_f}}` en el texto.
- Las imágenes van a `xref/` junto al documento raíz. `plt.show()` no hace falta (la figura se
  ve igualmente en la salida de la celda).

## 9. Datos de Excel o CSV de la carpeta de recursos

```latex
%#python
import math
import pandas as pd
# Ruta relativa a la carpeta del documento RAÍZ (1. Main): ".." sube a la del proyecto
ruta_q = "../999. Recursos/4. Calculos/caudales.xlsx"
df_q = pd.read_excel(ruta_q)                     # columnas: Año, Qmax (m3/s)
serie_q = df_q["Qmax (m3/s)"]
n_q = len(serie_q)
Q_medio = serie_q.mean()
Q_reg = serie_q.max()
anio_reg = int(df_q.loc[serie_q.idxmax(), "Año"])
# Ajuste de Gumbel por momentos y caudal de periodo de retorno T
alfa_g = math.sqrt(6) * serie_q.std() / math.pi
u_g = Q_medio - 0.5772 * alfa_g
T_g = 100                                         # periodo de retorno (años)
Q_T = u_g - alfa_g * math.log(-math.log(1 - 1 / T_g))
%#end

La serie contiene \py{n_q} años de caudales máximos anuales, con una media de
\qty{\py{f"{Q_medio:.1f}"}}{\cubic\metre\per\second} y un máximo registrado de
\qty{\py{f"{Q_reg:.1f}"}}{\cubic\metre\per\second} en \py{anio_reg}. El ajuste de Gumbel da un
caudal de periodo de retorno de \py{T_g}~años de
\qty{\py{f"{Q_T:.1f}"}}{\cubic\metre\per\second}.
```

- Las rutas parten **siempre** de la carpeta del documento raíz, aunque la celda esté en un
  capítulo de otra carpeta.
- CSV exportado desde Excel en español: `pd.read_csv(ruta, sep=";", decimal=",")`.
- Pyx detecta que la celda leyó ese archivo: si cambias el Excel, la siguiente compilación lo
  vuelve a leer.

## 10. Cálculo iterativo (scipy)

```latex
%#python
import math
from scipy.optimize import brentq
# Calado normal en un canal rectangular (Manning)
Q_n = 5.0          # caudal (m³/s)
b_n = 3.0          # ancho (m)
S_n = 0.002        # pendiente longitudinal (m/m)
n_n = 0.015        # rugosidad de Manning (s/m^(1/3))

def caudal_manning(y):
    A = b_n * y
    R = A / (b_n + 2 * y)
    return A * R**(2 / 3) * math.sqrt(S_n) / n_n

y_n = brentq(lambda y: caudal_manning(y) - Q_n, 1e-4, 20)    # calado normal (m)
y_cr = (Q_n**2 / (9.81 * b_n**2))**(1 / 3)                    # calado crítico (m)
%#end

El calado normal es $y_n = \py{f"{y_n:.3f}"}$~m y el crítico $y_c = \py{f"{y_cr:.3f}"}$~m:
la pendiente es \pyif{y_n > y_cr}{suave ($y_n > y_c$)}{fuerte ($y_n < y_c$)}.
```

- Las variables locales de una función (`A`, `R`) no ensucian el espacio de nombres.

## 11. Matrices (numpy + `tex`)

```latex
%#python
import numpy as np
from pyx import tex
# Matriz de rigidez local de una barra articulada
E_b = 210e6        # módulo de elasticidad (kN/m²)
A_b = 2.5e-3       # área (m²)
L_b = 4.0          # longitud (m)
k_b = E_b * A_b / L_b                       # rigidez axial (kN/m)
K_b = k_b * np.array([[1, -1], [-1, 1]])
%#end

\[
  \mathbf{K} = \frac{EA}{L}\begin{bmatrix} 1 & -1 \\ -1 & 1 \end{bmatrix}
  = \py{tex(K_b / 1e3, prec=6)} \cdot 10^{3}~\text{kN/m}
\]
```

- Un array en `\py{}` directamente es un error: siempre `tex(arr)` (dentro de modo matemático).
- En arrays, `prec` son **cifras significativas**; `env="pmatrix"` cambia los corchetes.

## 12. Cálculo simbólico (sympy)

```latex
%#python
import sympy as sp
x_s, L_s, q_s = sp.symbols("x L q", positive=True)
M_s = q_s * x_s * (L_s - x_s) / 2              # ley de momentos
V_s = sp.diff(M_s, x_s)                         # cortante: V = dM/dx
x_Mmax = sp.solve(sp.Eq(V_s, 0), x_s)[0]        # sección de momento máximo
M_smax = sp.factor(M_s.subs(x_s, x_Mmax))
%#end

\[
  M(x) = \py{tex(M_s)} \qquad V(x) = \frac{dM}{dx} = \py{tex(sp.expand(V_s))}
\]
El momento máximo se da en $x = \py{tex(x_Mmax)}$ y vale $M_{\max} = \py{tex(M_smax)}$.
```

- `\py{expr}` con un objeto sympy también funciona (sale envuelto en `\ensuremath`); `tex()` da
  el LaTeX desnudo para usarlo dentro de `$…$` o `\[…\]`.
- Los símbolos se crean con nombres de Python con sufijo (`x_s`) pero se muestran como
  `"x"`, `"L"`: el texto queda limpio sin pisar variables numéricas.

## 13. Proyecto con capítulos

En la raíz (`_Preámbulo.pltx`), después del preámbulo, solo los `\input`:

```latex
\input{./documento_1.pltx}
\input{./documento_2.pltx}
```

Cada capítulo (`documento_1.pltx`) empieza con la directiva de raíz:

```latex
% !TEX root = _Preámbulo.pltx
\chapter{Muro de contención}

%#python
H_muro = 4.0       # altura del muro (m)
%#end

La altura del muro es \qty{\py{H_muro}}{\metre}.
```

- Las celdas de todos los capítulos se ejecutan en el orden del documento raíz y comparten
  variables: el capítulo 2 puede usar `H_muro`.
- Como `\py{}` se evalúa con el estado final, **cada capítulo usa nombres propios** (sufijo
  `_muro`, `_c2`…) o un diccionario (`res_muro["E"]`).
- Compilar desde un capítulo compila la raíz. Las rutas son relativas a la carpeta de la raíz.

## 14. Planos en PDF

Un plano concreto (requiere `pdfpages`):

```latex
\includepdf[pages=-, fitpaper=true]{../999. Recursos/999. Planos/1.pdf}
```

Todos los planos de la carpeta, en orden natural (1, 2, …, 10):

```latex
%#python
import re
from pathlib import Path
carpeta_planos = Path("../999. Recursos/999. Planos")
orden_natural = lambda p: [int(t) if t.isdigit() else t.lower() for t in re.split(r"(\d+)", p.stem)]
planos = sorted(carpeta_planos.glob("*.pdf"), key=orden_natural)
anexo_planos = "\n".join(rf"\includepdf[pages=-, fitpaper=true]{{{p.as_posix()}}}" for p in planos)
%#end

\py{anexo_planos}
```

- Si un plano falta o está a medio escribir (AutoCAD aún trazando), Pyx pone un recuadro
  «No encontrado» / «PDF ilegible o incompleto» en su lugar y el resto compila.
- Planos muy pesados ralentizan el motor y el visor: exporta los PDF con resolución razonable.
