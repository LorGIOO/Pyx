# Sintaxis de Pyx

## 1. Celdas Python

```latex
%#python
import numpy as np
L = 6.0      # luz (m)
q = 12.5     # carga (kN/m)
M = q * L**2 / 8
%#end
```

- `%#python` y `%#end` son **comentarios LaTeX**: el archivo sigue compilando en cualquier
  editor. Cada uno debe empezar su propia línea (se admiten espacios delante).
- Al ejecutar, la app añade un identificador estable: `%#python id=a1b2c3d4`. No hace falta
  escribirlo; si ya está, **no lo cambies** (es la clave con la que se guardan los resultados y
  los bloques de handcalcs).
- El cuerpo es Python normal (tabuladores o espacios, `match`, `async`/`await` de nivel
  superior, anotaciones…). El espacio de nombres es **común a todas las celdas** del proyecto.
- Orden de ejecución: **orden del documento**, entrando en cada `\input`/`\include` donde
  aparece (las celdas de un capítulo se ejecutan en la posición de su `\input`). Profundidad
  máxima de `\input` anidados: 3.
- Una celda que falla **detiene** las siguientes en esa compilación (sus valores serían
  incorrectos). El error se ve en la celda (traza coloreada con la línea exacta del documento)
  y en «Avisos de Pyx».
- Dentro de entornos verbatim (`verbatim`, `Verbatim`, `lstlisting`, `minted`, `alltt`,
  `comment`, `filecontents`) los marcadores son **código mostrado**, no celdas.
- La celda **no deja rastro en el PDF**: desaparece del `.build.tex` (salvo las de handcalcs,
  que se sustituyen por su bloque).
- Magias de IPython admitidas en celdas normales: `%matplotlib inline`, `%time`, `%timeit`,
  `%%time`, `%%capture`, `%%writefile`, `%%html`, `!cmd`, `x = !cmd`, `%load_ext autoreload`…
  (cargan IPython la primera vez: ~1 s).

## 2. `\py{expresión}` — valores en el texto

- `expresión` es **cualquier expresión Python** evaluada en el espacio de nombres del kernel:
  `\py{M}`, `\py{round(M, 2)}`, `\py{f"{M:.2f}"}`, `\py{max(lista)}`, `\py{df.loc[0, 'Q']}`.
- Llaves **equilibradas**: las f-strings con llaves (`\py{f"{x:.3f}"}`) funcionan. Una
  `\py{` sin cerrar se ignora y se avisa (el resto del documento sigue compilando).
- Se evalúan **todas al final**, cuando ya han corrido todas las celdas, contra el estado
  final. Consecuencia: una variable reasignada después cambia también las `\py{}` anteriores.
  Usa nombres únicos por apartado o estructuras (`res["muro"]["F"]`).
- Si la expresión falla (NameError, NaN, array…), **no imprime nada** en el PDF y se lista en
  «Avisos de Pyx» con su línea. Nunca aparece «??» ni basura en la página.
- Funciona en modo texto y en modo matemático: `$F = \py{F}$~kN`, `\[ M = \py{M} \]`.
- **No** se evalúa: dentro de verbatim/`\verb`, ni en archivos `.tex` sin celdas (regla por
  archivo, ver `app.md`). En un comentario `% … \py{x}` sí se sustituye (queda comentado), pero
  una cadena multilínea escaparía del comentario: no pongas `\py{}` en comentarios.

### Formato del valor (estricto, pensado para documentos con validez técnica)

| Valor | Resultado |
|---|---|
| `int`, `bool`, enteros numpy | dígitos exactos (`True`/`False` para bool) |
| `float` | coma fija, 12 cifras significativas, sin ceros finales: `0.1+0.2` → `0.3`, `1e20` → `100000000000000000000`, `2.50` → `2.5` |
| `float` grande (≥10¹²) | representación exacta, sin ceros falsos: `12345678901234.5` |
| `float` extremo (\|x\|<10⁻⁹ o ≥10²¹) | `\ensuremath{1.5\times10^{-12}}` |
| `NaN`, `Inf` | **error** (nunca llegan al PDF) |
| `float32`/`float16` | su representación más corta (`0.1`, no `0.10000000149`) |
| array numpy 0-d | como escalar |
| array numpy | **error** → usa `tex(arr)` |
| `Decimal`, `Fraction` | coma fija exacta / `1/3` |
| pint `Quantity` | `\ensuremath{9.81\,\frac{\mathrm{m}}{\mathrm{s}^{2}}}` |
| sympy entero/flotante | como número |
| otro objeto sympy | `\ensuremath{<sympy.latex>}` |
| `str` | **LaTeX tal cual**; en cadenas de UNA línea se escapa un `%` suelto (`f"{r:.1%}"` → `25.0\%`). Las multilínea van crudas. |
| objeto con `_repr_latex_` | su LaTeX (matemáticas envueltas en `\ensuremath`) |
| cualquier otro | su texto **escapado** (`{'a': 1}` → `\{'a': 1\}`) |

Control del redondeo: hazlo tú en la expresión (`round(x, 2)`, `f"{x:.2f}"`). Para coma decimal
o separación de miles, deja el número en manos de siunitx: `\num{\py{round(x, 3)}}`,
`\qty{\py{round(F, 1)}}{\kilo\newton}` (o `\SI` en siunitx antiguo). Con pint, pasa la
magnitud: `\qty{\py{F.to('kN').m}}{\kilo\newton}`.

## 3. `\py*{expresión}` — mostrar la sintaxis literal

Imprime el texto `\py{expresión}` tal cual (como `\%` imprime `%`). Útil en manuales.

## 4. `\pyif{condición}{rama sí}{rama no}` — texto que reacciona al cálculo

```latex
La tensión máxima es \py{round(sigma, 1)}~MPa, por lo que la sección
\pyif{sigma <= fyd}{\textbf{CUMPLE}}{\textbf{\textcolor{red}{NO CUMPLE}}}.
```

- Se evalúa `bool(condición)` al final (como `\py{}`).
- `{rama no}` es opcional: `\pyif{c}{texto}` muestra `texto` o nada.
- Las ramas pueden contener párrafos, `\py{}`, figuras y otros `\pyif` anidados.
- Si la condición falla, se toma la rama «no» y se avisa en «Avisos de Pyx».

## 5. handcalcs (`%%render`, `%%tex`)

```latex
%#python
import handcalcs.render
from math import sqrt
%#end

%#python
%%render params
b = 0.30   # ancho (m)
h = 0.50   # canto (m)
f_ck = 25  # (MPa)
%#end

%#python
%%render 2
A_c = b * h
W = b * h**2 / 6
%#end
```

- Vale handcalcs 1 o 2, la que tenga el Python del usuario (con la 2 basta `import handcalcs`,
  y `params`, `short`… no hacen nada: usa sus comentarios `# hc: …`).
- `import handcalcs.render` es **obligatorio**, igual que en Jupyter (si falta: error
  `MagicNotRegistered`). Puede ir en una celda anterior o en líneas **previas** de la misma
  celda (extensión de Pyx: lo que va antes de `%%render` se ejecuta pero no se compone).
- La línea `%%render [opciones]` va sola. Opciones de handcalcs: `params` (valores en
  columnas), `long`, `short`, `symbolic`, `sympy`, un entero de precisión (`%%render 3`),
  `sci_not`. Primera línea de comentario equivalente: `# Parameters`, `# Long`, `# Short`,
  `# Symbolic`.
- El bloque compuesto (`\[ \begin{aligned} … \end{aligned} \]`) **sustituye a la celda en el
  PDF**, en su posición; en el editor se ve con KaTeX. `%%tex` además imprime el LaTeX.
- Una asignación por línea; comentarios al final de línea aparecen como descripción.
  Condicionales en el formato de handcalcs (`if h > 2: c = 1` / `else: c = 0`, una rama por
  línea). Bucles y funciones con varias líneas no se componen (calcúlalos en una celda normal).
- Las líneas `import`/`from` dentro del bloque se ejecutan pero no se componen.
- Opciones globales: `handcalcs.set_option("param_columns", 3)`,
  `"math_environment_start"` (por defecto `aligned`), `"line_break"`,
  `"preferred_string_formatter"` (`"~L"` para pint), `"decimal_separator"`… En cada
  compilación completa se reinician a sus valores por defecto (o a los guardados con
  `handcalcs.save_config()`): ponlas en una celda del documento si las quieres.
- Las variables de una celda handcalcs siguen disponibles para `\py{}` y celdas posteriores.
- Decorador: `from handcalcs import handcalc`; `@handcalc()` devuelve `(latex, valor)`;
  el `latex` se inserta con `\py{…}`.

## 6. El módulo `pyx`

```python
from pyx import figure, figtex, tabletex, tex, texesc
from pyx import display, HTML, Markdown, Image, Audio, Video
```

| Función | Uso |
|---|---|
| `figure(nombre, fig=None, dpi=150)` | Guarda la figura actual (o `fig`) en `xref/<nombre>.png` **junto al documento raíz** y devuelve la ruta relativa `"xref/<nombre>.png"`. Después de `plt.show()` en la misma celda, usa la figura recién mostrada. |
| `figtex(nombre, caption=None, label=None, width=0.8, fig=None, dpi=150, placement="htbp")` | Guarda la figura y devuelve el entorno `figure` completo (`\centering`, `\includegraphics[width=…\linewidth]`, `\caption`, `\label`). |
| `tabletex(obj, caption=None, label=None, prec=None, index=False, placement="htbp")` | Entorno `table` completo a partir de un DataFrame (vía `to_latex`: usa `\toprule`… de booktabs; con pandas ≥2 necesita `jinja2`). No alinea columnas ni fija decimales: para eso, `df.to_latex(index=False, float_format="%.2f", column_format="lrr")` en la celda (receta 6 de `ejemplos.md`). |
| `tex(obj, prec=None, env="bmatrix", index=False)` | LaTeX de un objeto: sympy → `sympy.latex` (modo matemático); pint → `{:~L}` (modo matemático); array numpy → `\begin{bmatrix}…` (modo matemático, amsmath); DataFrame/Series → `tabular`; float + `prec` → redondeado. |
| `texesc(s)` | Escapa `\ & % $ # _ { } ~ ^` para insertar texto arbitrario. |
| `display(…)`, `HTML`, `Markdown`, `Image`, `Audio`, `Video` | Salidas ricas **en el editor** (no en el PDF). |

**`prec` no significa lo mismo en todos los casos**: con un `float` son **decimales**
(`%.{prec}f`); con arrays de numpy y DataFrames son **cifras significativas** (`%.{prec}g`:
`prec=3` convierte `1234.5` en `1.23e+03`). Para tablas con decimales fijos, redondea antes
(`df.round(2)`) y no pases `prec`.

> ⚠️ **`figure()` y `figtex()` se llaman SIEMPRE dentro de la celda que dibuja**, guardando el
> resultado en una variable, y en el texto se pone la variable:
>
> ```latex
> %#python
> import matplotlib.pyplot as plt
> from pyx import figtex
> plt.plot(x, y)
> fig_perfil = figtex("perfil", caption="Perfil longitudinal", label="fig:perfil")
> %#end
>
> \py{fig_perfil}
> ```
>
> Escribir `\py{figtex("perfil")}` directamente en el texto **produce una imagen en blanco**
> (comprobado): las `\py{}` se evalúan al final, cuando Pyx ya ha cerrado todas las figuras al
> terminar cada celda (como Jupyter inline), así que se guarda una figura nueva y vacía.
> Lo mismo con `\includegraphics{\py{figure("g")}}`: usa `p = figure("g")` en la celda.

Ejemplo de matriz: `\[ K = \py{tex(K, prec=3)} \]` (`K` array de numpy; `prec` = cifras
significativas).

## 7. Directivas en comentarios

- `% !TEX root = ../_Preámbulo.pltx` — en un capítulo: qué documento raíz compilar.
- `% !TeX program = pdflatex` (o `xelatex`, `lualatex`) — motor del documento (por defecto
  xelatex; el ajuste por documento en Configuración tiene prioridad).
