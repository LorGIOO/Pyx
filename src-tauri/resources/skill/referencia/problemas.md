# Diagnóstico de problemas en Pyx

## Método

1. **Reproducir y leer antes de cambiar nada.** Fuentes, de más a menos directa:
   - la salida de la celda (traza coloreada con la línea del documento);
   - el bloque **«===== Avisos de Pyx =====»** al principio del registro (celdas fallidas,
     `\py{}`/`\pyif{}` que fallaron con su línea, celdas sin `%#end`, archivos ilegibles);
   - el panel **Problemas** (errores de LaTeX con archivo y línea reales);
   - el **registro completo** del motor y el final **«===== Tiempos de Pyx =====»**
     (ms en celdas, ms en el motor, nº de pasadas, «proceso nuevo» si lo hubo);
   - la carpeta de trabajo `%LOCALAPPDATA%\Pyx\build\<nombre>-<huella>\` (`<nombre>.log`,
     `.build.tex`, `pyx-mapas.json`);
   - registros de MiKTeX: `%LOCALAPPDATA%\MiKTeX\miktex\log\xelatex.log`,
     `miktex-dvipdfmx.log` (con hora: muestran qué compilación arrancó y si terminó).
2. **Separar de quién es el fallo**: del documento/plantilla (error en `memoria.sty`, macro mal
   escrita), del entorno (falta un paquete de Python o LaTeX, un PDF a medio escribir) o de Pyx.
   Para demostrar que es de Pyx, reproduce con un documento mínimo y compáralo con la misma
   ejecución en Jupyter/TeXstudio.
3. Probar siempre **sobre copias** (nunca sobre el proyecto real).

## El PDF no se actualiza

| Causa | Cómo reconocerla | Solución |
|---|---|---|
| Una compilación anterior se quedó colgada y las nuevas esperan en cola | Barra «Compilando…» fija; en el Administrador de tareas hay `xelatex`/`miktex-dvipdfmx` consumiendo CPU | Versiones con vigilante: se detiene sola (≤120 s) y lo explica. Si quedaron procesos huérfanos de una versión antigua: terminarlos y recompilar. |
| La compilación terminó sin PDF nuevo | Barra roja «sin PDF»; error fatal en el log | Corregir el error que señala el log |
| PDF con errores recuperados | Barra ámbar «Compilado con errores» | El PDF sí es nuevo; revisa Problemas |
| `\py{x}` muestra el último valor de `x`, no el de ese punto | La variable se reasigna en un capítulo posterior | Nombres únicos (`x_c1`) o diccionarios |
| Cambió un archivo externo (Excel, CSV, imagen generada fuera, `.sty`) | El código no cambió | **Compilar** (Ctrl+Mayús+B: desde cero). Las versiones actuales detectan solas los archivos leídos y los que lee el motor. |
| Un capítulo editado en pantalla no se tenía en cuenta | `\input{./capitulo.pltx}` con versiones antiguas (la ruta con `./` no se reconocía como el archivo abierto) | Guardar el capítulo antes de compilar o actualizar Pyx (corregido) |
| El visor muestra el PDF de otro documento | Aviso de «PDF de otro documento» | Compilar el documento activo |

Último recurso, con la app cerrada: borrar la carpeta de trabajo del proyecto en
`%LOCALAPPDATA%\Pyx\build\` (es una caché: se regenera; el `.pltx` conserva su copia).

## `\py{}` no imprime nada o imprime algo raro

- **Nada**: mira «Avisos de Pyx». Causas: `NameError` (la celda que la define no se ejecutó o
  falló antes; una celda que falla detiene las siguientes), resultado `NaN`/`Inf`, un array de
  numpy (usa `tex(arr)`), llaves desequilibradas, el archivo es un `.tex` **sin celdas** (sus
  `\py{}` no se evalúan: conviértelo en `.pltx` o añade una celda), o está dentro de un entorno
  verbatim/`\verb`.
- **Error de LaTeX en esa línea**: la cadena insertada tiene caracteres especiales (`_ & # $ ~ ^`)
  → `texesc(s)`; o se escribió sin `r""` y contiene `\t`, `\f`, `\b`, `\n` reales.
- **Número con demasiados o pocos decimales**: redondea en la expresión (`round(x, 2)`,
  `f"{x:.2f}"`) o usa siunitx (`\num{\py{x}}`).
- **`\num{\py{F}}` falla con pint**: `\py{F}` ya sale tipografiado; pasa la magnitud
  `\py{F.to('kN').m}`.
- **Un `%` se come el resto de la línea**: solo pasa con cadenas multilínea (las de una línea
  se escapan solas) → `\%` en la cadena.

## Figuras

| Síntoma | Causa | Solución |
|---|---|---|
| Imagen **en blanco** en el PDF | `\py{figtex("x")}` o `\includegraphics{\py{figure("x")}}` escritos en el texto: se evalúan al final, cuando las figuras ya se cerraron | Llamar `fig_x = figtex(...)` / `p = figure(...)` **en la celda que dibuja** y poner `\py{fig_x}` / `\py{p}` |
| La figura de otra celda | `figure()` sin figura abierta usa la última que mostró `plt.show()` | Igual: llamarla en la celda que dibuja, o pasar `fig=` |
| «No encontrado: xref/…» | La celda que guarda la figura falló o no se ejecutó | Revisar la celda; Compilar |
| Figura vieja | Visor con caché o compilación sin re-ejecutar la celda | Compilar (desde cero) |

## handcalcs

| Síntoma | Causa | Solución |
|---|---|---|
| `MagicNotRegistered` | Falta `import handcalcs.render` en esta sesión | Ponlo antes (celda previa o líneas previas de la misma celda) |
| `No module named 'handcalcs'` | Pyx no trae bibliotecas: handcalcs se instala en el Python de cada uno | El botón «Instalar» de la celda, o `pip install handcalcs` |
| `a` y `= 2` en líneas distintas / «Extra alignment tab» | Un `set_option("math_environment_start", "gathered")` activo | Quitarlo o fijar `"aligned"`; recompilar desde cero (las opciones se reinician) |
| El bloque no aparece en el PDF | La celda no tiene `%%render`/`%%tex` en su propia línea, o falló | Revisar la celda; Compilar desde cero |
| No compone un bucle o una función | handcalcs solo compone asignaciones de una línea y condicionales de una línea por rama | Calcula en una celda normal y compón solo el resultado |
| Error al componer con un número de línea | handcalcs no sabe tipografiar esa línea (Pyx la señala) | Simplificarla o sacarla del `%%render` |
| Unidades pint feas | Formato por defecto | `handcalcs.set_option("preferred_string_formatter", "~L")` |

## El kernel

| Síntoma | Solución |
|---|---|
| No arranca / «Python no encontrado» | Configuración → Python: elegir el intérprete; la detección automática prefiere el que prepara Pyx y, si no, uno con alguna biblioteca instalada |
| `ModuleNotFoundError` | `%pip install paquete` en una celda (mismo Python que el kernel) y reiniciar el kernel |
| Una celda no termina | Botón parar (KeyboardInterrupt, conserva variables); si no surte efecto, la parada forzada que ofrece la app; o Ctrl+Alt+R |
| Las variables «desaparecen» al compilar | Normal: Compilar empieza desde cero y re-ejecuta todo |
| Log: «Python : proceso nuevo: el documento modificaba …» | Una celda modificó una librería (`math.pi = …`): por seguridad se usa un Python nuevo. Evitar parchear librerías |
| `input()`/`getpass()` fallan | No hay consola: asignar los valores en el código |
| `PicklingError … está definido en una celda` con multiprocessing | Mover la función a un `.py` junto al documento, o `joblib.Parallel` |
| Valores de otro documento | Todos los documentos abiertos comparten UN kernel; la compilación de cada uno parte de cero |

## `\celda` / Excel

- **Una `\celda` no escribe nada en el PDF** (desde 2.6): la celda está vacía o tiene un error de Excel (`#¡VALOR!`, `#¡REF!`, `#N/A`, `#¡DIV/0!`, o una fórmula sin resultado guardado que Pyx no sabe calcular, como BUSCARV). No sale ningún símbolo; el aviso está en el editor (texto naranja junto al comando: «E44 está vacía — no sale en el PDF»), en el cartel del ratón y en Problemas. Abre el libro en Excel, corrige y guarda (Ctrl+S). La compilación sigue igualmente. (Hasta 2.5 salía ∅ o el error en naranja en el PDF.)
- **Pyx ha cambiado `\celda{E44}` por `\celda{E45}`**: es el anclado de 2.6. Se insertó una fila en Excel y Pyx corrige la referencia para que siga al mismo dato (como las fórmulas de Excel). Si no se quiere, Ctrl+Z en el editor tras compilar. Si se cambian muchos valores y a la vez se mueven filas, solo corrige lo seguro y el registro lo dice.
- **Los decimales no son los que quiero**: se cambian en Excel (formato de celda / Aumentar-Disminuir decimales) y se guarda. Pyx ya no tiene `[.2f]`, `[coma]`… (retirados en 2.5: se ignoran con aviso).
- **Sale punto y quiero coma (o al revés)**: depende del idioma del documento (`\usepackage[spanish]{babel}` → coma).
- **Tabla desalineada o fila que desaparece**: usa columnas normales (`l`, `c`, `r`) en vez de `S`/`P{…}{…}`/`Q{…}{…}` de siunitx; con las de siunitx, un texto escrito a mano en esa columna debe ir entre llaves `{muy bien}`.
- **Un rango fuera de una tabla da «Misplaced alignment tab»**: un rango escribe `&` entre celdas; úsalo dentro de un `tabular`, o pide celdas sueltas.
- **`\cell{…}` no hace nada**: sin `\hoja`/`\sheet` en vigor ni `[libro=…]`, el alias inglés se deja intacto (por si es de otro paquete). Añade el libro.
- **Una imagen sale como un recuadro con su ruta**: era la «vista previa rápida» de 2.4 (retirada en 2.5). Actualiza Pyx.

## La compilación tarda mucho

Lee «Tiempos de Pyx» para saber dónde se va el tiempo.
- **Motor** (lo habitual): el preámbulo de `memoria.sty` carga ~116 paquetes (tikz, pgfplots,
  tcolorbox, minted, breqn, fontspec…) y cuesta ~2 s por pasada antes de tipografiar nada.
  Reducirlo es la mayor ganancia: quitar de la plantilla lo que no se usa (pedir permiso antes
  de tocarla). Más pasadas = índices o referencias que cambiaron (normal la primera vez).
  PDFs de planos enormes en `\includepdf` cuestan en el motor y en el visor.
- **Celdas**: las compilaciones en vivo/al guardar son incrementales; Compilar re-ejecuta todo
  desde cero. Para iterar sobre el texto, usa la compilación en vivo; cachea cálculos largos
  (`joblib.Memory`, guardar resultados en disco).
- **Primera compilación tras abrir**: importar librerías; el precalentamiento lo adelanta al
  abrir el documento.

## Se queda compilando o «Pyx detuvo el motor»

El vigilante detiene una pasada en bucle y lo explica al final del registro
(«===== Pyx: compilación detenida =====» + últimas líneas). Causas reales encontradas:
- `\includepdf[pages=-]{plano.pdf}` mientras AutoCAD aún escribía el PDF (pdfpages cuenta 0
  páginas y xelatex itera sin fin). Hoy la guarda lo sustituye por «PDF ilegible o incompleto».
  Espera a que termine de trazar y recompila.
- Una macro que se llama a sí misma o un `\loop` sin salida en la plantilla o el documento.

## Recuadros en el PDF

- **«No encontrado: ruta»** — la ruta es relativa a la carpeta de la **raíz** (no a la del
  capítulo); revisa mayúsculas (en Linux importan), extensión y `\graphicspath`.
- **«PDF ilegible o incompleto: ruta»** — el PDF está vacío, truncado, a medio escribir o
  bloqueado por otro programa: vuelve a exportarlo/ciérralo y recompila.

## SyncTeX (Ctrl+clic)

- **Abre un `.build.tex`** o no encuentra nada justo tras abrir el proyecto → compila una vez
  (Ctrl+Mayús+B) en la sesión. Nunca edites un `.build.tex`.
- **Ctrl+clic en el código no salta** → la línea no produce nada en el PDF (celda, comentario,
  preámbulo): haz clic en una línea de texto cercana. Si nada funciona: el índice SyncTeX
  (`<nombre>.synctex.gz`) falta porque la última pasada se abortó → recompila.

## Errores que no son de Pyx

- Errores dentro de `memoria.sty` u otro `.sty` (el log muestra el archivo): son de la
  plantilla. Señálalos con su línea y pide permiso antes de editarla.
- `runsystem(latexminted …)…disabled`: minted necesita *shell-escape*, que Pyx no activa. Para
  mostrar código usa `listings` (o `verbatim`).
- Fuentes de `fontspec` que no existen en el sistema: instalar la fuente o cambiarla en la
  plantilla.
