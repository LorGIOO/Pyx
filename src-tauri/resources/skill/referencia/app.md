# Cómo funciona Pyx

## Archivos

| Tipo | Qué es | Regla |
|---|---|---|
| `.pltx` | **Contenedor ZIP** (como un `.docx`): `source.tex` (el código), `outputs.json` (resultados de las celdas) y `build/` (la carpeta de trabajo: `.aux`, `.toc`, SyncTeX, PDF…). Se empaqueta solo al **guardar** (Ctrl+S). | **Siempre** se procesa: celdas, `\py{}`, `\pyif{}`. |
| `.tex` | LaTeX plano. | **LaTeX puro** salvo que contenga celdas `%#python`: sin celdas, sus `\py{}` no se evalúan (no imprimen nada). |
| `.sty`, imágenes, PDFs | Fuentes del usuario. | Se quedan en la carpeta del proyecto; Pyx nunca escribe junto a ellas. |

Un `.pltx` no se puede abrir con un editor de texto (es un zip): se edita en Pyx.
Al abrir un `.pltx` se ven al instante su PDF y los resultados guardados de las celdas, **sin
ejecutar nada**. Si el código de una celda cambió desde que se calculó, su salida aparece
marcada **«desactualizado»**.

## Proyecto multiarchivo y documento raíz

Estructura habitual del usuario:

```
Proyecto/
  1. Main/
    _Preámbulo.pltx      ← raíz: \documentclass{report} \usepackage{memoria} … \input{./documento_1.pltx}
    documento_1.pltx     ← capítulo (sin \documentclass)
    memoria.sty          ← su plantilla (carga los paquetes)
    portada.pdf
  999. Recursos/
    1. Logos/ …   2. Imagenes/ …   4. Calculos/ …   999. Planos/1.pdf
```

- Compilar un capítulo **compila su raíz**. La raíz se encuentra por: `% !TEX root = …` en el
  capítulo; si no, un documento abierto con `\documentclass` que lo incluya; si no, un `.tex`/
  `.pltx` de su carpeta o de la carpeta padre que lo `\input`/`\include`.
- `\input{./capitulo.pltx}` y `\input{capitulo}` (prueba `.tex` y luego `.pltx`) funcionan.
- El **directorio de trabajo del kernel y del motor es la carpeta de la RAÍZ**: todas las rutas
  relativas (Python y LaTeX) parten de ahí, aunque la celda viva en un capítulo.
- Lo que está abierto en el editor se compila **tal y como está en pantalla**, aunque no se
  haya guardado; lo que no está abierto, desde el disco.
- Un `.pltx` sin `\documentclass` ni `\begin{document}` y sin raíz es un documento **solo de
  Python**: compilar = ejecutar las celdas (no hay PDF).

## La compilación, paso a paso

1. Se reúne el árbol de `\input` (hasta 3 niveles) y se analiza cada archivo una vez.
2. Se ejecutan las celdas en orden de documento (ver «modos» abajo).
3. Se evalúan todas las `\py{}` y condiciones de `\pyif{}` contra el estado final.
4. Se escribe una copia limpia `<nombre>.build.tex` de cada archivo procesado: sin celdas, con
   los valores sustituidos, los bloques de handcalcs en su sitio y unas **guardas** en el
   preámbulo de la raíz (ver abajo). Estas copias viven en la **carpeta de trabajo**, nunca en el
   proyecto, y no se editan.
5. Se ejecuta el motor (xelatex por defecto) **desde la carpeta de la raíz**, con
   `-output-directory` = carpeta de trabajo. Repite pasada solo si TeX lo pide («Rerun…») o si
   cambió un índice/lista (`.toc`, `.lof`, `.tocA` de tocloft…).
6. Se carga el PDF. El registro termina con «===== Tiempos de Pyx =====» (celdas, motor, total).

**Carpeta de trabajo**: `%LOCALAPPDATA%\Pyx\build\<nombre>-<huella>\` (en Linux `~/.cache/Pyx`). Ahí están el PDF, el `.log`, el `.aux`, el SyncTeX, los
`.build.tex` y `pyx-mapas.json`. Se empaqueta dentro del `.pltx` al guardar. Para exportar el
PDF hay una acción explícita (copia: «Guardar una copia del PDF» del visor). **2.8.1**: con
*Configuración → Compilación → El PDF → «Guardar el PDF junto al documento al compilar»*
(`autoSavePdf`, apagado por defecto) cada compilación copia el PDF junto al documento principal
con su nombre (`Informe.pltx` → `Informe.pdf`); si está bloqueado por otro programa, solo avisa
en el registro.

### Modos

| Modo | Cuándo | Qué hace |
|---|---|---|
| **Compilar y ver** (Ctrl+Mayús+B, botón) | Petición explícita | Ejecuta lo necesario y abre el visor. Las pasadas intermedias van sin PDF (`-no-pdf`/`-draftmode`); con XeLaTeX el PDF se genera **una sola vez** al final con xdvipdfmx. |
| **Recompilar desde cero** | Botón «Recompilar desde cero» | Kernel nuevo, todas las celdas desde un espacio de nombres limpio, sin `.aux` ni SyncTeX previos (dos pasadas). |
| **En vivo** | Al dejar de escribir (~1,1 s, adaptativo) | Incremental: solo re-ejecuta celdas desde la primera que cambió; omite el motor si nada de lo que lee cambió (incluye `.tex` sin celdas, `.sty`, imágenes y `.bib` vía `-recorder`). Se suspende si la última compilación tardó >40 s. Los documentos solo-Python no compilan en vivo. |
| **Al guardar** | Ctrl+S | Como en vivo. |

Ejecución incremental (registro del kernel): se saltan las celdas iniciales que el kernel ya
ejecutó **exactamente así** y en el mismo orden. Cualquier divergencia, otra carpeta, un error o
una interrupción → reinicio y ejecución completa. Si una celda saltada **leyó un archivo** de
datos (CSV, Excel, `open()`…) que ha cambiado desde entonces, también se reinicia todo.

Una solicitud que llega mientras se compila **se encola** y se ejecuta al terminar con el texto
del momento; no se pierde.

### Estados de la barra

- verde «correcto»; **ámbar «Compilado con errores»** (hay PDF, LaTeX se recuperó de errores);
  rojo «sin PDF».
- El panel «Problemas» lista los errores del log (con archivo y línea reales) y el bloque
  «===== Avisos de Pyx =====» (celdas que fallaron, `\py{}`/`\pyif{}` fallidos, celdas sin
  `%#end`, archivos ilegibles).

## Guardas que Pyx inyecta (para que nada roto llegue a la página ni cuelgue la compilación)

Se añaden antes de `\begin{document}` de la raíz, solo si hacen falta, sin pisar lo existente:
- `graphicx` y `amsmath` si se usan (`\includegraphics`, bloques de handcalcs).
- Definición de entornos verbatim usados pero no cargados (`lstlisting`…), y de estilos
  `lstlisting` nombrados.
- `\py`, `\py*`, `\pyif` como macros que no imprimen nada (por si alguno sobrevive).
- **Archivos que faltan** en `\input`, `\include`, `\includegraphics`, `\includepdf`,
  `\lstinputlisting`, `\verbatiminput` → recuadro «No encontrado: ruta» + aviso; el resto
  compila.
- **PDFs ilegibles** (vacíos, truncados, a medio escribir por AutoCAD, bloqueados) en
  `\includepdf`/`\includegraphics` → recuadro «PDF ilegible o incompleto: ruta». Sin esto,
  xelatex con `\includepdf[pages=-]` entraba en un bucle infinito.

## Vigilante del motor

Una pasada de LaTeX nunca puede colgar la app: Pyx la detiene si el mismo error se repite
cientos de veces en la misma línea (bucle), si lleva 120 s sin dar señal, o si supera 20 min.
El registro explica la causa («===== Pyx: compilación detenida =====») y las últimas líneas.
El motor y su dvipdfmx van en un *Job Object* de Windows: si Pyx se cierra, mueren con él.
Tras una pasada abortada, la siguiente empieza limpia (sin `.aux` a medias).

## Vista previa en vivo de `\py{}`

Junto a cada `\py{…}` del editor aparece su valor en gris («= 78.54»), calculado con el estado
actual del kernel, sin compilar. Las expresiones con efectos secundarios (`lst.pop()`,
`next(it)`, `random…`) no se previsualizan (se calculan al compilar). Se desactiva en
Configuración (`pyGhost`).

## SyncTeX

- **Ctrl+clic en el PDF** → abre el archivo fuente (`.pltx`/`.tex`) en la línea y palabra.
- **Ctrl+clic en el código** o **Ctrl+Alt+F** → salta a ese punto del PDF y lo resalta.
- Las líneas se traducen a través del mapa `.build.tex` ↔ fuente (las celdas quitadas desplazan
  líneas). Un bloque handcalcs apunta a la cabecera de su celda.
- Limitación actual: justo tras abrir un proyecto, antes de compilarlo en la sesión, el Ctrl+clic
  puede abrir el `.build.tex` interno o no encontrar nada. Solución: compilar una vez
  (Ctrl+Mayús+B). Nunca edites un `.build.tex`: se regenera.

## Atajos (por defecto, reconfigurables en Configuración → Atajos)

| Atajo | Acción |
|---|---|
| Ctrl+Enter | Ejecutar la celda actual |
| Mayús+Enter | Ejecutar la celda y avanzar |
| Ctrl+Alt+C | Nueva celda Python |
| Ctrl+Alt+Enter | Ejecutar todas las celdas |
| Ctrl+Alt+R | Reiniciar el kernel |
| Ctrl+Mayús+P | **Paleta de comandos**: todas las acciones, con su atajo (2.6) |
| Ctrl+Mayús+B | Compilar y ver |
| Ctrl+Alt+Mayús+B | Recompilar desde cero (kernel nuevo, sin auxiliares) |
| Ctrl+Alt+M | Conectar una IA (Claude, ChatGPT/Codex, local…) |
| Ctrl+Alt+A | Chat con IA (panel lateral) |
| Ctrl+Alt+J | Ir a donde está editando la IA |
| Ctrl+Alt+K | Ver u ocultar los cambios de la IA |
| Alt+Mayús+F | Alinear la tabla del código (fuera de una tabla: todas) |
| Ctrl+Alt+B | Mostrar/ocultar la barra lateral |
| Ctrl+Alt+L | Mostrar/ocultar el registro |
| Ctrl+Alt+I | Interrumpir la ejecución |
| Ctrl+Mayús+E / O / U / Y | Paneles Explorador / Estructura / Índice / Símbolos |
| Ctrl+F1 | Mostrar/ocultar la cinta |
| Ctrl+Alt+Mayús+T / G / A | Insertar tabla / imagen / archivo |
| Ctrl+Alt+F | Búsqueda directa (código → PDF) |
| Ctrl+Alt+P | Mostrar/ocultar visor PDF |
| Ctrl+Alt+T | Terminal integrada (para `pip install …`) |
| Ctrl+Alt+D | Dividir el editor |
| Ctrl+Alt+Z | Modo zen |
| Ctrl+S / Ctrl+N / Ctrl+O / Ctrl+W | Guardar / Nuevo / Abrir / Cerrar pestaña |
| Ctrl+F | Buscar (editor o PDF según el foco) |
| Ctrl+R / Ctrl+Mayús+F | Reemplazar / Buscar en todo el proyecto |
| Ctrl+Alt+S / Ctrl+Alt+O | Guardar todo / Abrir carpeta de proyecto |
| Ctrl+, | Configuración |

Cada acción de la app tiene atajo editable en Configuración → Atajos (2.6); la paleta los muestra todos.

## Requisitos

Python 3 en el PATH (o elegido en Configuración → Python; la detección automática prefiere el que
prepara Pyx y, si no, uno con alguna biblioteca) y una distribución LaTeX con xelatex (MiKTeX en
Windows). Pyx no trae ni necesita ninguna biblioteca de Python: las que use el documento las
instala el usuario. Habituales en cálculo:
`pip install numpy scipy matplotlib pandas sympy pint handcalcs openpyxl jinja2`.
