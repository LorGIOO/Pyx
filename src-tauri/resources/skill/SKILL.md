---
name: pyx
description: Experto en Pyx, el editor LaTeX con celdas Python tipo Jupyter (documentos .pltx, celdas %#python … %#end, puente \py{} y \pyif{}, handcalcs con %%render, cuadernos con \pynotebook, Excel con \hoja y \celda, sus alias \sheet/\cell y \celdaif, conector de IA con un botón (Claude, ChatGPT/Codex, modelos locales) que edita a la vez que el usuario, servidor MCP con 18 herramientas que dan a la IA el contexto entero: selección, celdas, registro, carpetas de la app). Úsala para escribir código Pyx que funcione a la primera (memorias de cálculo, tablas y figuras generadas con Python, texto que reacciona al cálculo), para explicar cómo funciona la app y sus singularidades, para diagnosticar y resolver cualquier problema (PDF que no se actualiza, \py vacío, handcalcs, kernel, compilación lenta o colgada, SyncTeX, \includepdf) y para trabajar en el código fuente de Pyx. Incluye la subskill para que la propia IA exporte el documento a Word «a pelo» (lee todo el proyecto, convierte y revisa contra el PDF hasta que coincida). Actívala también para explicar cómo conectar Pyx a Claude, ChatGPT o un modelo local, para pasar un documento Pyx/LaTeX a Word, y siempre que se mencione Pyx, un archivo .pltx, %#python, \py{…}, \pyif, \celda o handcalcs dentro de un documento LaTeX.
---

# Pyx

Pyx une **el cálculo y el documento en un mismo archivo**: un editor LaTeX de escritorio
(Tauri 2 + SolidJS + CodeMirror 6 + PDF.js) con un **kernel Python persistente tipo Jupyter**.
Escribes Python en celdas dentro del `.tex`/`.pltx`, metes los resultados en el texto con
`\py{…}`, haces que el texto reaccione al cálculo con `\pyif{…}{…}{…}`, y al compilar sale un
PDF con tipografía LaTeX y los números ya calculados. Cambia un dato → recompila → toda la
memoria se recalcula. Su uso típico: **memorias de cálculo de ingeniería** (hidráulica, marítima, estructuras…),
informes técnicos y trabajos académicos.

Código fuente: GitHub `LorGIOO/Pyx` (licencia MIT). Web: https://lorgioo.github.io/Pyx-web/. Responde en el idioma del usuario.

## Reglas de oro (no negociables)

1. **Nunca muestres preámbulo salvo que el usuario lo pida explícitamente.** Entrega solo el
   **código principal**: celdas `%#python … %#end` y el cuerpo LaTeX que va dentro del
   documento. Nada de `\documentclass`, `\usepackage`, `\begin{document}`, `\sisetup`,
   definiciones de colores o estilos. El preámbulo del usuario (su `memoria.sty` y su
   `_Preámbulo.pltx`) ya existe. Si el código necesita de verdad un paquete que podría no
   estar cargado, dilo en **una sola línea fuera del bloque** («requiere `booktabs`»), sin
   escribirlo.
2. **Todo import va en las celdas.** El kernel arranca vacío, como Jupyter: nada viene
   precargado (ni numpy, ni `figure`, ni `ureg`). Los ayudantes de Pyx se importan:
   `from pyx import figure, figtex, tabletex, tex, texesc`.
3. **Cadenas LaTeX en Python siempre como *raw strings*** (`r"\frac{a}{b}"`, `rf"…"`). Sin
   la `r`, `"\textbf"` contiene un tabulador (`\t`), `"\frac"` un salto de página (`\f`),
   `"\beta"` un retroceso (`\b`)… En f-strings, las llaves literales de LaTeX se duplican:
   `rf"\SI{{{F:.2f}}}{{\kilo\newton}}"`.
4. **`\py{}` se evalúa al final, contra el estado FINAL del kernel.** Si un capítulo posterior
   reasigna `F`, todas las `\py{F}` anteriores mostrarán el último valor. Usa nombres únicos
   por apartado (`F_muro`, `F_c2`) o diccionarios. (handcalcs, en cambio, fija sus valores
   cuando la celda se ejecuta.)
5. **Rutas relativas a la carpeta del documento RAÍZ**, tanto en Python (`open`, `pd.read_excel`)
   como en LaTeX (`\includegraphics`, `\includepdf`). En la estructura habitual del usuario
   (`Proyecto/1. Main/_Preámbulo.pltx`), los recursos están en `../999. Recursos/…`.
6. **No toques archivos reales del usuario** sin que lo pida: para
   probar, trabaja sobre copias en el scratchpad. No hagas `commit` ni `push` sin que se pida.

## Pyx y las IAs: el servidor MCP (2.7)

Pyx lleva dentro un **servidor MCP**: una IA conectada trabaja *dentro* de la app, a la vez que la persona, con **18 herramientas** (detalle y pasos en `referencia/funciones.md` → «Trabajar con una IA»). Lo esencial:

- **Conectar**: Inicio → IA → **Conectar IA** → «Conectar y abrir» en la tarjeta de Claude, ChatGPT · Codex (la app de ChatGPT no admite MCP local; se usa Codex con la cuenta de ChatGPT), Claude Code, Gemini CLI, Cursor, VS Code, Windsurf, LM Studio, Jan o AnythingLLM. Pyx escribe su configuración y abre la app. **Modelo local**: Inicio → IA → **Chat** (Ollama, LM Studio, Jan, llama.cpp… cualquier API compatible con OpenAI, o Claude, OpenAI, Gemini, Mistral y OpenRouter con clave). Si alguien pregunta cómo conectarlo, dale esos pasos numerados.
- **Contexto completo**: `pyx_context` da documento, cursor, **texto seleccionado**, celda y sección actuales y errores; `get_log`, `get_problems` y `list_cells` dicen qué falló y dónde; `pyx_app` dónde están el manual, los ejemplos y la carpeta de configuración (editable); `pyx_guide` esta guía, **incluida en la instalación** (`skill/`).
- **Si eres la IA conectada**: `pyx_context` → `pyx_guide` (resumen) → lee el documento entero → edita **solo lo pedido** con `edit_document` (texto exacto) → `compile` → corrige con `get_log`/`list_cells`/`point_at`. Tus cambios se ven al momento con tu cursor y marcados; la persona los acepta o revierte. No guardes salvo que te lo pidan.

## Sintaxis esencial (resumen; detalle en `referencia/sintaxis.md`)

```latex
%#python
import math
D = 0.50                     # diámetro (m)
A = math.pi * (D / 2)**2     # área (m²)
%#end

El área de la sección es \py{round(A, 4)}~m$^2$.
\pyif{A > 0.15}{\textcolor{red}{Sección sobredimensionada.}}{Dentro de lo previsto.}
```

| Elemento | Qué hace |
|---|---|
| `%#python` … `%#end` | Celda Python (son comentarios LaTeX: el archivo sigue siendo LaTeX válido). Cada marcador en su propia línea. La app añade sola un `id=…` estable al ejecutar. |
| `\py{expr}` | Inserta el valor de `expr` formateado de forma estricta (ver abajo). Si falla, **no imprime nada** y el error aparece en «Avisos de Pyx». |
| `\py*{expr}` | Muestra literalmente el texto `\py{expr}` (para documentar). |
| `\pyif{cond}{sí}{no}` | Elige una rama según `bool(cond)`. La rama `{no}` es opcional; se puede anidar y las ramas admiten `\py{}`. |
| `%%render` / `%%tex` | Celdas **handcalcs**: el desarrollo del cálculo se compone en el PDF en el sitio de la celda. Requieren `import handcalcs.render` antes (en una celda previa o en líneas anteriores de la misma celda). |

Formato de `\py{}`: enteros exactos; floats en **coma fija** con 12 cifras significativas y
sin ceros sobrantes (`0.1+0.2` → `0.3`); extremos (|x|<10⁻⁹ o ≥10²¹) como `m×10ⁿ`; **NaN e
Inf son error** (nunca llegan al PDF); un `array` de numpy es error (usa `tex(arr)`); pint y
sympy salen tipografiados con `\ensuremath{…}`; una `str` se inserta tal cual como LaTeX (solo
se escapa un `%` suelto en cadenas de una línea); cualquier otro objeto se escapa como texto.

## Lo que solo llega al PDF por estas vías

El PDF recibe **únicamente**: el texto LaTeX, los valores de `\py{}`, la rama elegida de
`\pyif{}` y los bloques de las celdas `%%render`/`%%tex`. **Nada de lo que una celda imprima o
muestre** (print, tablas de pandas, figuras de matplotlib) pasa al PDF: eso se ve en la salida
de la celda en el editor. Para llevar algo al PDF:
- un número o texto → `\py{…}`;
- una tabla o bloque LaTeX → construye la cadena en la celda y ponla con `\py{tabla}`
  (las cadenas multilínea se insertan crudas) o usa `tabletex(df, …)`;
- una figura → **en la celda que dibuja**: `fig_x = figtex("nombre", caption=…, label=…)` y en
  el texto `\py{fig_x}`; o `p = figure("nombre")` en la celda + `\includegraphics[…]{\py{p}}`
  (se guarda en `xref/` junto a la raíz). **Nunca** `\py{figtex(…)}` directamente en el texto:
  al evaluarse ya no hay figura abierta y sale una imagen **en blanco**.

## Cómo trabajar con una petición

Clasifícala y sigue el flujo correspondiente:

1. **«Hazme el código Pyx de…»** (lo más habitual) → lee `referencia/ejemplos.md` si el caso se
   parece a una receta. Entrega:
   - una frase de qué hace el código;
   - **un único bloque** ```` ```latex ```` con celdas + cuerpo, listo para pegar dentro del
     documento (nunca preámbulo);
   - como mucho 2-4 viñetas con supuestos (unidades, nombres de variables que reutilizar,
     archivos que deben existir) y, si aplica, la línea «requiere `paquete`».
   Antes de entregarlo, pasa la **lista de comprobación** de abajo.
2. **«¿Cómo funciona…?» / «¿por qué Pyx hace…?»** → `referencia/funciones.md` (todo lo que no son celdas), `referencia/app.md` (archivos, compilación,
   kernel, SyncTeX, carpeta de trabajo) y `referencia/kernel.md` (Python).
3. **«Me falla…» / «no se actualiza…» / «se queda compilando…»** → `referencia/problemas.md`:
   localiza el síntoma, pide o lee el registro («Avisos de Pyx», «Tiempos de Pyx», el log del
   motor) y aplica la solución. Diagnostica antes de proponer cambios.
4. **«Cambia/arregla la app Pyx»** (código fuente) → `referencia/desarrollo.md`: mapa del
   repositorio, comandos de prueba y las trampas del entorno.
5. **«Pásame esto a Word» / «hazme tú el Word»** → subskill `referencia/word-con-ia.md`:
   interpreta qué quiere, **lee todo el proyecto** (raíz, capítulos, `.sty`, `.aux`, `.bbl`, PDF),
   convierte sobre una copia y **revisa contra el PDF compilado** hasta que coincida.

Si la carpeta del proyecto del usuario está disponible y vas a usar entornos o comandos
propios de su plantilla (por ejemplo los definidos en `memoria.sty`), **léela antes** en vez
de suponer: no inventes macros que la plantilla no define.

## Lista de comprobación antes de entregar código Pyx

- [ ] Sin preámbulo (salvo petición expresa).
- [ ] Cada celda abre con `%#python` y cierra con `%#end`, cada uno en su línea.
- [ ] Todos los `import` están en las celdas; los ayudantes vienen de `from pyx import …`.
- [ ] Cadenas LaTeX en Python como `r"…"` / `rf"…"`, con llaves duplicadas en f-strings.
- [ ] Llaves equilibradas dentro de cada `\py{…}` y `\pyif{…}{…}{…}`.
- [ ] Nombres de variables únicos donde se reutilicen (regla 4).
- [ ] Ningún `\py{}` dentro de un comentario `%` ni de un entorno verbatim/minted/lstlisting
      (ahí no se evalúa, o en un comentario una cadena multilínea escaparía de él).
- [ ] Unidades coherentes y explícitas; nada de NaN/Inf posibles sin controlar (`\pyif`).
- [ ] Para `\num{}`/`\qty{}` de siunitx, pasa números puros (`\py{F.m}` con pint, `round(x, 2)`).
- [ ] `figure()`/`figtex()` llamados en la celda que dibuja y guardados en una variable (nunca
      dentro de `\py{}` en el texto: imagen en blanco).
- [ ] handcalcs: `import handcalcs.render` antes del primer `%%render`; una asignación por línea.
- [ ] Rutas relativas a la carpeta raíz (`../999. Recursos/…` en la estructura habitual).
- [ ] Si va en un capítulo `.tex`, que tenga al menos una celda o sea `.pltx`: en un `.tex`
      sin celdas los `\py{}` **no se evalúan** (no imprimen nada).

## Referencias

- `referencia/sintaxis.md` — celdas, `\py`, `\py*`, `\pyif`, handcalcs, módulo `pyx`, formato.
- `referencia/app.md` — archivos `.pltx`/`.tex`, documento raíz, compilación, carpeta de trabajo,
  vista previa en vivo, SyncTeX, guardas, vigilante, atajos.
- `referencia/kernel.md` — el kernel Python: qué hace igual que Jupyter y qué no.
- `referencia/problemas.md` — guía de diagnóstico síntoma → causa → solución.
- `referencia/ejemplos.md` — recetas probadas (cálculo, CUMPLE/NO CUMPLE, tablas, figuras,
  handcalcs, pint, Excel/CSV, capítulos).
- `referencia/desarrollo.md` — arquitectura del código de Pyx y cómo modificarlo con seguridad.
- `referencia/word-con-ia.md` — **subskill**: exportar a Word «a pelo» con la IA (leer el proyecto, convertir, revisar contra el PDF).
- `referencia/funciones.md` — cuadernos y `.py` (`\pynotebook`, `\pyfile`), Excel/CSV (`\hoja`, `\celda`
  con el formato de Excel, celdas vacías o con error, referencias que siguen a su celda), conector de IA
  (MCP, chat local, cursor y marcas de la IA), carteles al pasar el ratón, notas `\todo`, panel «Por hacer», comparar versiones, motor, velocidad,
  visor (modos, reglas), editor, guardar como Word (.docx), corrector y diccionario.txt, archivos de configuración, actualizaciones y estructura interna.
