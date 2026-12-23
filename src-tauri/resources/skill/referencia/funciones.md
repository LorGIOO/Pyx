# Todo lo demás que hace Pyx (2.7)

Referencia de las funciones que no son celdas ni `\py{}`: datos externos,
notas, revisión, visor, configuración y estructura interna. Úsala para
responder «¿cómo hago…?» y para diagnosticar.

## Cuadernos de Jupyter y archivos `.py`: `\pynotebook` / `\pyfile`

```latex
\pyfile{calculos/datos.py}
\pynotebook{calculos/oleaje.ipynb}
La altura de ola de diseño es $H_s = \py{Hs}$~m.
```

- Los dos comandos son el mismo y admiten ambos tipos; sin extensión, `\pyfile{x}` busca `x.py` y `\pynotebook{x}` busca `x.ipynb`.
- Ruta: primero relativa al documento principal (como `\input`), luego a la carpeta del capítulo.
- No escriben nada en el PDF: desde ese punto, `\py{}`, `\pyif` y las celdas ven las variables del archivo (también funciones, que se llevan lo que usan).
- **No se vuelven a ejecutar**: los valores vienen, por orden, del kernel de Jupyter abierto (VS Code, JupyterLab), de los valores guardados, o de ejecutar el archivo una vez. Si el código cambió con Jupyter cerrado, solo se ejecutan las celdas modificadas y las que dependen de ellas.
- Con «compilar al escribir», Pyx vigila esos archivos y los datos que leen: guardar en VS Code actualiza el PDF.
- Un `.py` con separadores `# %%` se ejecuta por bloques.
- Varios archivos con la misma variable: cada `\py{}` usa la del archivo **más próximo por encima**.
- Las figuras del cuaderno no se traen: se guardan como archivo y se colocan con `\includegraphics`.

## Excel y CSV sin Python: `\hoja` y `\celda`

```latex
\hoja[Mediciones]{datos/obra.xlsx}
El presupuesto total es de \celda{E8} euros, $x = \celda{E9}$.
\begin{tabular}{lrrr}\toprule \celda{A1:D1} \\ \midrule \celda{A2:D7} \bottomrule\end{tabular}
```

- `\hoja[Hoja]{libro.xlsx}` (o `.xlsm`, `.csv`) vincula libro y hoja hasta el siguiente `\hoja`; puede ir en el preámbulo. Un capítulo sin `\hoja` propio usa el del documento principal.
- **Alias en inglés** (idénticos): `\sheet` = `\hoja`, `\cell` = `\celda`, `\cellif` = `\celdaif`. Un `\cell`/`\cellif` sin libro en vigor se deja intacto (puede ser de otro paquete).
- `\celda{E4}`, rango `\celda{E4:E8}` (fila → `a & b`, columna → filas de tabla, bloque → cuerpo de tabla), transpuesto `\celda[T]{…}`, otra hoja `\celda{Resumen!B2}`, nombres definidos `\celda{Caudal}`.
- **Libro u hoja por celda**: `\celda[hoja=Datos]{E4}`, `\celda[libro=otro.xlsx]{B2}` (también `sheet=`, `book=`), o una palabra suelta = hoja (`\celda[sedimentos]{E4}`), con extensión = libro.
- **Opciones del corchete: solo `T`, la hoja y el libro.** Desde 2.5 **no hay formatos propios** (`[.3f]`, `[coma]`, `[abs]`, plantillas, `cmd=`, `color=`, `[excel]` se retiraron: se ignoran y se avisa en el registro). No los sugieras nunca.
- **Sale lo que Excel MUESTRA**: decimales del formato de la celda (`0.000` → tres; «Aumentar decimales» en Excel + guardar → uno más en el PDF), miles, `%`, fechas, horas, texto del formato (`0.00 "kN"` → `12.50 kN`). Celda «General»: como Excel, ≤ 10 cifras significativas, sin ruido de coma flotante. Redondeo de Excel (1,005 → 1,01). **Para cambiar decimales: en Excel, no en Pyx.**
- **Coma o punto decimal = idioma del documento**: babel (`[spanish]`, la última lengua de sus opciones o de las de la clase) o polyglossia (`\setdefaultlanguage`). Español, francés, alemán… → `0{,}5`; inglés o sin idioma → `0.5`. La coma va como `{,}`, válida en texto y en `$…$`.
- **Tipografía la decide el LaTeX alrededor**: `\celda{E4}` = texto del documento; `$\celda{E4}$` = fórmula; `\textbf{\celda{E4}}` etc. Alrededor de un rango se aplica a cada celda (`\textbf{\celda{A2:G2}}`).
- **Tablas con columnas normales** (`l`, `c`, `r`, `p{…}`): no hacen falta columnas siunitx `S`/`P{…}{…}`/`Q{…}{…}` para los números. Filas escritas a mano conviven con las de `\celda`. (El texto de una celda va entre llaves `{muy bien}`, inofensivo en cualquier columna.)
- **Vacías y con error no escriben nada (2.6)**: una celda vacía o con `#¡REF!`, `#¡DIV/0!`, `#N/A`, `#¡VALOR!`… **no pone nada en el PDF** (ni símbolo ni marca), como si estuviera en blanco. **Nunca detienen la compilación, el índice ni la tabla.** El aviso está en el editor: texto naranja junto al comando («E44 está vacía — no sale en el PDF»), cartel del ratón y lista de Problemas. Lo mismo para una dirección, hoja o archivo que no existe.
- **Referencias ancladas (2.6)**: Pyx guarda una «foto» de cada hoja usada (solo huellas de los valores). Al compilar, si en Excel se insertaron o borraron filas/columnas, encuentra dónde fue cada celda y **reescribe la referencia en el documento** (`\celda{E44}` → `\celda{E45}`), también en capítulos cerrados. Mientras se escribe, el valor en gris avisa «ahora en E45 (se corrige al compilar)». Cambiar valores sin mover nada no toca ninguna referencia; con cambios masivos + filas movidas solo corrige lo seguro y lo dice el registro.
- **Trazabilidad completa (2.8.1)**: de cada celda usada se recuerda también su valor, el **rótulo de su fila** (texto a la izquierda) y la **cabecera de su columna** (texto encima). Así se encuentra aunque la hoja sea grande y el cambio pequeño, y también si se **corta y pega** en otro sitio (`\celda{F2}` → `\celda{I11}`, se respetan los `$`). Editar el valor sin moverla no cambia la referencia. Pyx **vigila los libros** del documento: al guardar en Excel compila solo (aunque la compilación en vivo esté apagada) y reescribe todos los `\celda` afectados (abiertos en el editor con un solo Ctrl+Z; cerrados, en disco). La IA no tiene que «arreglar» referencias a mano tras cambios en el Excel.
- **Condicional**: `\celdaif{A1}{>0.35}{sí}{no}` (`{no}` opcional): `> < >= <= = <>` con número o texto (`="muy bien"`, sin mayúsculas), `vacía`/`empty`, `no vacía`. Las ramas pueden llevar `\celda`.
- El valor se ve en gris junto al comando en el editor (errores y vacías en naranja; en `\celdaif`, «valor prueba → sí/no»); al pasar el ratón, un cartel muestra lo que se imprimirá. Ctrl+clic abre Excel en esa celda. Sin subrayado azul.
- Autocompletado de argumentos (2.6): dentro de `\celda[`/`\hoja[` se ofrecen las hojas del libro; en `\hoja{`, `\input{`, `\includegraphics{`, las rutas del proyecto.
- Se lee lo que Excel **guardó** (Ctrl+S). Fórmulas sin resultado guardado se **calculan** (aritmética, comparaciones, `&`, SI anidados con texto, IFS, Y/O/NO, SI.ERROR, SUMA, PROMEDIO, MIN, MAX, CONTAR(A), CONTAR.SI, SUMAR.SI, PROMEDIO.SI, SUMAPRODUCTO, MEDIANA, PERCENTIL, CUARTIL, DESVEST, VAR, REDONDEAR…, TRUNCAR, ABS, RAIZ, POTENCIA, RESIDUO, EXP, LN, LOG, trigonométricas, textos, INDICE, COINCIDIR…); si no sabe (BUSCARV), `#¡VALOR!` en naranja + aviso. Celdas combinadas se leen en cualquiera de sus celdas. `.xls` antiguo no se lee.
- CSV: separador `;` y coma decimal del Excel español entendidos.

## Trabajar con una IA: conector y chat (2.7)

Inicio → IA → **Conectar IA** (Ctrl+Alt+M): una tarjeta por asistente (Claude, ChatGPT · Codex, Claude Code, Gemini CLI, Cursor, VS Code · Copilot, Windsurf, LM Studio, Jan, AnythingLLM) con su estado (instalado, conectado). **«Conectar y abrir»** escribe Pyx en la configuración de esa app como servidor MCP por stdio (`Pyx --mcp-stdio`, copia de seguridad `*.antes-de-pyx`) y la abre; Claude Desktop se reinicia si estaba abierto (pregunta antes). La app de ChatGPT no admite servidores MCP locales: con la cuenta de ChatGPT se usa **Codex**, en una terminal en la carpeta del proyecto. Si la IA llama con Pyx cerrado, el puente abre Pyx y espera. «Desconectar» quita a Pyx de esa configuración. «Avanzado»: interruptor del servidor (HTTP en `127.0.0.1` con token), JSON para otras apps MCP, cambiar el token.

**Chat local** (Inicio → IA → Chat, Ctrl+Alt+A; pestaña «Chat con IA» del panel lateral): Pyx detecta Ollama (11434), LM Studio (1234), Jan (1337), GPT4All, KoboldCpp, text-generation-webui, vLLM, llama.cpp/LocalAI (8080), LiteLLM, Msty, e inicia Ollama o LM Studio si están instalados y parados. Vale cualquier endpoint compatible con OpenAI (`…/v1`), y en los ajustes del chat (el nombre del modelo, arriba) hay botones para **Claude, OpenAI, Gemini, Mistral y OpenRouter** con su clave; Pyx guarda una clave por proveedor y lista los modelos. El modelo usa las mismas herramientas por *tool calling*; uno sin herramientas solo responde (Pyx lo avisa). Recomendados en local: qwen3 (4B o más; los de 1–2B responden, pero editan mal) y gpt-oss.

- **Ajustes**: «memoria» (tokens de contexto; con Ollama, 16384 si se deja vacío, porque su valor de fábrica recorta el documento sin avisar) y «Pensar antes de responder» (Ollama; más lento, desactivado de fábrica).
- **Peticiones rápidas** en el chat vacío: mejorar lo seleccionado, arreglar los errores, revisar la celda, resumir. En el editor, clic derecho sobre una selección → **«Pedir a la IA sobre la selección…»**.
- Cada bloque de código de una respuesta tiene **Insertar** (en el cursor, marcado como cambio de la IA) y **Copiar**. Si algo falla, se dice qué ha pasado y hay **Reintentar**. Detener corta también la celda o la compilación que la IA tenga en marcha.

**Edición simultánea**: la persona sigue escribiendo mientras la IA edita. La IA tiene **cursor con su nombre y color**; lo que añade se resalta, lo que quita sale tachado y hay una barra en el margen. Un documento cerrado se abre en una pestaña al fondo (no cambia la pestaña activa). Los cambios de la IA **no entran en el Ctrl+Z** de la persona: se **aceptan** o **revierten** uno a uno (clic derecho sobre el cambio) o todos (barra de estado «Claude · N cambios», panel de chat, paleta). Ctrl+Alt+J localiza a la IA, Ctrl+Alt+K oculta/muestra las marcas. `write_document` solo marca las líneas que cambian.

Herramientas (18) — lo que la IA puede hacer dentro de Pyx:

| Herramienta | Para qué |
|---|---|
| `pyx_context` | **Todo lo que la persona tiene delante**: documento activo, línea del cursor, **texto seleccionado** (con sus líneas), celda y sección donde está, índice del documento, última compilación con sus primeros errores, kernel. La primera llamada siempre. |
| `pyx_state` | Resumen breve: documentos abiertos, proyecto, PDF. |
| `read_document` | Texto numerado de un documento (el abierto con sus cambios sin guardar, o el del disco; también archivos de configuración y plantillas). |
| `edit_document` | Sustituye un fragmento EXACTO: el cambio se ve al momento, marcado, con el cursor de la IA. |
| `write_document` | Crea un archivo o reemplaza todo su texto (solo marca lo que cambia). |
| `save_document`, `open_document`, `list_files` | Guardar, abrir en Pyx, listar una carpeta. |
| `compile` | Compila (ejecuta celdas, lee Excel, genera el PDF) y devuelve errores y avisos. |
| `get_problems` | Errores y avisos de la última compilación (archivo, línea, mensaje). |
| `get_log` | El **registro** completo; `errors_only` deja solo los errores con contexto; `grep`, `tail`. |
| `list_cells` | Celdas de Python con número, líneas, código y **su última salida o error** (`index` para una). |
| `point_at` | Lleva el cursor de la IA a una línea con una nota («falta la unidad») y opcionalmente la vista de la persona. |
| `run_python` | Ejecuta código en el kernel del documento (mismas variables que las celdas; devuelve figuras). |
| `read_excel` | Valores de un rango de Excel/CSV como los lee `\celda`. |
| `pdf_page` | Una página del PDF como imagen, para comprobar la maquetación. |
| `pyx_app` | Dónde está todo en ese equipo: versión, instalación, **manual en PDF**, **ejemplos**, **guía para IAs** (`skill/`) y la **carpeta de configuración** (`config.json`, `theme.css`, plantillas de tablas/figuras/archivos, `macros.json`, `symbols.json`), editable si la persona lo pide. |
| `pyx_guide` | Esta guía (resumen, sintaxis, funciones, problemas, app, kernel, ejemplos, desarrollo), incluida en la instalación. |

**Si eres un asistente conectado**: 1) `pyx_context`; 2) antes de escribir Pyx, `pyx_guide` (resumen); 3) lee el documento entero con `read_document` para entender el contexto y cambia **solo** lo pedido con `edit_document` (texto exacto, cambios pequeños; vuelve a leer antes de cada cambio porque la persona puede estar escribiendo); «mejora la redacción de lo seleccionado» = edita esas líneas y nada más; 4) `compile`, y si falla `get_problems` / `get_log` (`errors_only`) / `list_cells` para localizar el error, `point_at` para señalarlo y corrígelo; 5) no guardes salvo que te lo pidan.

**El chat** recibe lo esencial de esta guía (reglas de oro, sintaxis y qué llega al PDF) y cada mensaje de la persona lleva el contexto actual (documento, cursor, selección, celda, errores) y el texto del documento, entero o la parte que rodea al cursor si es largo, así que «mejora lo seleccionado» o «revisa la celda 3» funcionan sin explicar más.

### Cómo conectar una IA a Pyx (pasos para dar a la persona)

1. Abre Pyx. En la pestaña **Inicio**, grupo **IA**, pulsa **Conectar IA** (o Ctrl+Alt+M).
2. **Claude (app de escritorio)**: en su tarjeta, **«Conectar y abrir»**. Si Claude estaba abierto, Pyx pregunta y lo reinicia. En Claude aparece Pyx entre las herramientas (icono de herramientas/conectores); pídele algo sobre tu documento.
3. **ChatGPT**: la app de ChatGPT no admite servidores locales; se usa **Codex** con tu cuenta de ChatGPT. Tarjeta «ChatGPT · Codex» → **«Conectar y abrir»**: abre una terminal con Codex en la carpeta del proyecto (si no está instalado, **«Descargar»**; se instala con `npm i -g @openai/codex` y se inicia sesión con la cuenta de ChatGPT).
4. **Claude Code, Gemini CLI, Cursor, VS Code · Copilot, Windsurf, LM Studio, Jan, AnythingLLM**: igual, «Conectar y abrir» en su tarjeta.
5. **Modelo local sin apps** (Ollama, LM Studio, Jan, llama.cpp…): abre el servidor (Pyx inicia Ollama o LM Studio si están instalados), Inicio → IA → **Chat** (Ctrl+Alt+A), elige el modelo detectado y escribe. Recomendados con herramientas: qwen3 (4B o más), gpt-oss. Un servidor remoto compatible con OpenAI vale con su dirección y clave.
6. **Otra app MCP**: «Conectar IA» → Avanzado → copia el JSON (stdio: `Pyx --mcp-stdio`; o HTTP en `127.0.0.1` con token).
7. Para quitarlo: «Desconectar» en la tarjeta (se restaura la configuración anterior, guardada como `*.antes-de-pyx`). Para ocultarlo todo: Configuración → General → «Mostrar el conector de IA».

Problemas típicos: la IA no ve a Pyx → reinicia la app de IA tras conectar; «Pyx no responde» → abre Pyx (con Pyx cerrado, el puente lo abre y espera); un modelo local que solo habla y no edita → no sabe usar herramientas, cambia de modelo; tarda minutos → quita «Pensar antes de responder» o usa uno más pequeño; olvida lo anterior → sube la memoria en los ajustes del chat.

Configuración → General → **«Mostrar el conector de IA»**: desactivado, desaparecen el grupo IA, el panel de chat, sus atajos y comandos, y el servidor se apaga.

**El módulo de gráficos `.tikz` y `grafico()` de la 2.6 se retiraron en la 2.7**: un `.tikz` sigue siendo pgfplots normal y compila con `\input`; `from pyx import grafico` ya no existe.

## Notas al margen (todonotes)

- `\usepackage{todonotes}` + `\todo{texto}`: Pyx ensancha **solo las páginas con una nota al margen**, hacia la derecha y lo justo para que quepa (notas de 4–5 cm); el papel, los márgenes, la cabecera y el pie no se mueven. Una línea punteada marca el borde real. `\missingfigure` y `\todo[inline]` no ensanchan.
- Configuración → Visor PDF → «Notas \todo»: **Página más ancha** o **En el margen** (la página no cambia y las notas se estrechan para caber).
- El botón de notas del visor las oculta (Pyx carga `todonotes` con `disable`); el PDF se imprime tal como se ve.
- En el visor, las páginas ensanchadas se alinean por la izquierda con las demás.
- Con `babel` en español, `\listoftodos` se titula «Por hacer».

## Panel «Por hacer» (barra lateral → Índice)

Lista con clic (lleva a la línea en el código y al sitio en el PDF):
- `\todo{…}` y `\missingfigure{…}`;
- comentarios `% TODO …`, `% FIXME …`, `% POR HACER …`, `% NOTA …` — también al final de una línea con `\py{…}` o `\celda{…}` para anotar un valor;
- `# TODO …` dentro de las celdas de Python.
En un documento comparado, la sección **Cambios** lista cada añadido y borrado.

## Comparar versiones (latexdiff integrado)

Archivo → Revisar → «Comparar versiones», sin instalar nada:
- versión anterior: otro `.tex`/`.pltx` o lo último guardado en disco;
- estilos UNDERLINE (azul subrayado / rojo tachado), CFONT, CCHANGEBAR (barra en el margen), BOLD;
- «Varios archivos» = `--flatten` (expande `\input`, `\include`, `\subfile`);
- cambios dentro de títulos, pies y notas (el índice muestra el título limpio); tablas, figuras y fórmulas cambiadas aparecen enteras con la etiqueta `[-- table]` / `[+ table]`;
- al final, los cambios de las celdas de Python;
- escribe `<nombre>-diff.tex` junto al documento, lo abre y lo compila; el botón ± del visor muestra u oculta las correcciones.
- Para comparar con Git: `git show HEAD:informe.tex > informe-anterior.tex` y elegirlo.

## Motor de LaTeX

Prioridad: motor elegido para el documento (Configuración → Compilación) › línea `% !TeX program = pdflatex` › lo que el documento pide (`\pdfgentounicode`, `\input glyphtounicode` → pdfLaTeX; `fontspec`, `unicode-math`, `polyglossia` → XeLaTeX; `\directlua` → LuaLaTeX) › motor por defecto. Un motor no instalado se sustituye y se avisa; las órdenes de pdfTeX no detienen a XeLaTeX/LuaLaTeX. La barra de estado muestra el motor usado.

## Velocidad de compilación

- Una pasada normalmente; otra solo si TeX la pide o cambia un índice. Pasadas intermedias sin PDF.
- XeLaTeX: el PDF (xdvipdfmx) se genera **una sola vez** al final; «Tiempos de Pyx» muestra su tiempo aparte.
- Preámbulo ya cargado: un motor queda en pausa con el preámbulo leído para la siguiente compilación.
- (La «vista previa rápida» con imágenes como recuadros se retiró en 2.5: las imágenes salen siempre reales. Si xdvipdfmx omitiera una imagen, Pyx repite la pasada con el controlador de XeLaTeX.)
- Sobrecoste medido frente a xelatex solo (como TeXstudio): documento de 93 páginas con 720 `\py`, recompilar 1,13 s con Pyx frente a 0,98 s de xelatex sin Python. El análisis del texto es lineal: miles de `\py`/`\celda` en líneas o tablas largas cuestan milisegundos.
- Diagnóstico: Registro → Salida → «===== Tiempos de Pyx =====» (celdas, pasadas, bibliografía, PDF, preparación). La barra de estado muestra, al pasar el ratón, el tiempo transcurrido.

## Visor de PDF

- **Ajuste en un solo botón (2.7)**: una pulsación ajusta a la página entera (alto), la siguiente al ancho, y así (como el visor de Google). Ajustado, la página llega al borde sin marco gris. Antes de compilar, una portada discreta con el logo de Pyx y el botón Compilar, sobre el mismo fondo que la página de inicio.
- Modos: continuo, **una página a la vez**, **dos páginas** (botón de páginas de la barra o Configuración → Visor). En «una página» solo se ve una: la rueda la recorre si está ampliada y pasa de página al final; AvPág/RePág, ← →, Inicio y Fin pasan de página.
- Las anotaciones se mantienen al hacer zoom mientras se dibuja; la figura de Python (`figure()`) se escribe de forma atómica y solo si cambia. Una imagen dibujada como **recuadro con su ruta** era la antigua «vista previa rápida» (retirada en 2.5).
- Ctrl+clic → código (SyncTeX); con el visor ampliado, el editor vuelve para mostrar el sitio.
- Botón derecho o rueda pulsada arrastran; con el derecho pulsado, la rueda hace zoom. Doble clic = lupa; la rueda cambia su aumento. Modo noche (también en la lupa).
- Anotar: resaltar/subrayar/tachar texto, lápiz, rotulador, líneas, flechas, formas, cuadros de texto, comentarios, borrador, láser; guardar PDF con anotaciones; copiar lista de correcciones.
- **Reglas** (en la barra de anotación): regla recta, escuadra con transportador y transportador circular, en mm, cm, in, pt o px y ángulos en grados, radianes o gon, a escala real del papel. Arrastrar mueve; el círculo o la rueda giran (Mayús 15°, Alt 0,1°; imán a 15° salvo con Alt); clic en el ángulo lo pone a 0; clic derecho la quita. Con lápiz, rotulador, línea o flecha, un trazo que empieza junto a un borde lo sigue (rectas con cualquier ángulo; arcos en el borde del transportador).

## Editor

- **Autocompletado de Python que entiende el código (2.7)**, también sin kernel (con kernel, jedi + el mismo orden): dentro de `print(▮` las variables con su tipo; tras `np.`, `pd.`, `plt.`, `math.`, `df.` (DataFrame), `ax.` (Axes), `fig.`, una lista, un dict o una cadena, sus funciones y métodos; en `plt.plot(x, y, ▮` los argumentos `label=`, `color=`… y los parámetros de las funciones propias. Se abre al escribir `(` o `,`. **Orden por probabilidad** en Python y LaTeX: frecuencia general (`pr` → `print`, `\se` → `\section`), uso en el proyecto y lo que la persona elige (se recuerda).
- **Panel lateral redimensionable (2.7)**: se arrastra su borde derecho; doble clic, ancho normal.
- Los símbolos dibujados vuelven a su comando solo con el **cursor** encima, no con una selección (antes la vista temblaba al seleccionar).
- **Carteles al pasar el ratón (2.6)** sobre `\py{}`, `\celda{}`, una fórmula, una firma de Python o un error: no salen mientras se escribe (1,5 s de calma y un movimiento real del ratón), cualquier tecla los cierra, la rueda también, y se abren **hacia el lado contrario a la línea del cursor** (nunca la tapan). Un solo cartel reúne error + acciones (corregir, «No volver a marcar esto»). Configuración → Editor → «Carteles al pasar el ratón»: automáticos / **solo con Ctrl** / nunca, y el retardo (por defecto 700 ms).
- **Selección en columna** con el botón central del ratón (como VS Code); **Alt+Mayús+F alinea** las `&` y `\\` de la tabla del código.
- **Listas de opciones** en los argumentos: entornos de `\begin{`, rutas en `\input{`/`\includegraphics{`, hojas en `\hoja`/`\celda[`, etiquetas en `\ref{`, paquetes y clases, colores.
- **Subrayados coherentes**: no se marcan llaves, rutas, siglas ni código; el clic derecho ofrece la corrección y «No volver a marcar esto».
- **Paleta de comandos** (Ctrl+Mayús+P) con todas las acciones; atajos editables para todo.
- **Cierre automático siempre**: `(`→`()`, `[`→`[]`, `{`→`{}`, `\[`→`\[ \]`, `\(`→`\( \)`. Escribir el cierre delante del que puso Pyx lo salta; Retroceso entre un par vacío borra ambos.
- **Envolver la selección**: con texto seleccionado, `(`, `[`, `{` o `$` lo rodean. Al escribir un comando sobre la selección el texto queda **dentro de sus llaves** (como TeXstudio): eligiéndolo en el autocompletado (`\textb` → `\textbf{texto}`; en `\textcolor{color}{texto}` va al argumento «texto», si no al primero) o escribiendo la llave `{` … `}`.
- **Ortografía**: sugerencias ordenadas con la palabra correcta primero (tildes, c/s/z, b/v, ll/y, g/j, h, dos errores). La revisión gramatical (azul) ignora todo lo que toca un comando o una fórmula.
- **Botones de tabla** (añadir/quitar filas y columnas) en cualquier entorno con columnas: `tabular`, `tabularx`, `longtable`, `array`, entornos propios (`tablagris`…), columnas `P{1}{3}`, `@{}`, `>{…}`; respeta `\\[2pt]` y las celdas con `\celda`.
- Comandos de símbolo dibujados: `\textordfeminine` → ª, `\S` → §, `\textdegree` → °… (vuelven al tocarlos; Configuración → Editor).
- «Mis símbolos» (panel Σ): comandos propios y **símbolos desde un SVG** (se convierten en un comando dibujado con TikZ, del tamaño y color del texto; Pyx lo define al compilar).
- **Corrector sin conexión (2.8): un solo `diccionario.txt`** (carpeta de configuración) con `[palabras]` («Agregar al diccionario»), `[gramática es]` y `[gramática en]` (una regla por línea: `expresión => corrección | explicación`; `a|b` = alternativas; la corrección es opcional) y `[desactivadas]` («No volver a marcar esto»). Pyx escribe en él sus reglas la primera vez; la persona las edita, borra o añade, y las versiones nuevas solo añaden las nuevas. Se abre en Configuración → Comprobación del lenguaje → «Abrir diccionario.txt»; al guardarlo se aplica.
- Explorador (Abrir carpeta): arrastrar archivos a una carpeta los mueve (con el puntero: funciona en Windows; soltar en el hueco vacío = raíz); «Nuevo archivo/carpeta» de la cabecera crean en la carpeta seleccionada; F2 renombra; Supr a la papelera; Mayús+Alt+C copia la ruta, Ctrl+Mayús+Alt+C la relativa.
- Pegar con clic derecho no pide permiso (Pyx lee el portapapeles).
- **Sesión (2.9)**: Configuración → General → Sesión, «Al abrir Pyx»: continuar donde se dejó (documentos y carpeta) o empezar de cero.

## Novedades de la 2.9

- **Menú Archivo** (Alt+F): página completa como la de Word: Inicio y Abrir (recientes con buscador), Información (datos del documento, comparar versiones), Exportar (PDF, Word).
- **Historial de cambios** (Ctrl+Mayús+H): línea del tiempo de todos los archivos de texto del proyecto (`.pltx`, `.tex`, `.sty`, `.bib`, `.py`…), aunque los cambie otro programa. Muestra el antes y el después y «Volver a esta versión» actúa solo sobre ese archivo. Los guardados seguidos en menos de un minuto cuentan como una versión; hasta 1000 por archivo; no guarda Excel, imágenes ni `.ipynb`. Vive en la carpeta de datos de Pyx (`changes/`), no en el proyecto.
- **Editar tablas desde el visor**: un clic en una celda del PDF abre la barra de tabla (texto, filas, columnas, alineación, líneas). Intro guarda, Tab pasa a la siguiente (en la última añade fila), Ctrl+Z deshace, Esc cierra. Configuración → Visor PDF → Tablas. Las tablas que escribe Python y las giradas con `\rotatebox` se editan en el código.
- **Pestañas en ventanas** (arrastrar fuera, clic derecho o Ctrl+Alt+Mayús+W): el mismo documento en otra ventana; al cerrarla vuelve la pestaña.
- **El PDF no se apaga** al abrir un `.sty`, `.bib` o `.tex` auxiliar, y compilarlos compila el documento que los usa.
- **Anotar**: comentarios unidos al texto seleccionado (siguen a sus palabras al recompilar), lista de comentarios (Alt+L), ocultarlos (Alt+V), trazo recto con Mayús, un clic = un punto, y reglas que muestran distancia y ángulo.
- **Modo noche** (Alt+I): las imágenes conservan sus colores.
- **Atajos**: todas las herramientas tienen uno y se cambian en Configuración → Atajos de teclado.
- **Chat con IA**: también con clave de Claude, OpenAI, Gemini, Mistral u OpenRouter; clic derecho sobre una selección → «Pedir a la IA sobre la selección…».

## Guardar como Word (.docx) (2.8)

**Archivo → Exportar → Word** (Ctrl+Alt+Mayús+D), comando «Guardar como Word» de la paleta, o **Guardar como** con el tipo «Documento de Word». Pyx compila si hace falta y convierte el `.build.tex` (con los `\py{}` ya resueltos) usando el `.aux`, `.toc`, `.lof`, `.lot`, `.bbl`, el PDF y SyncTeX. **Sin plantillas**: mide el PDF (página, márgenes, fuentes, tamaños, colores, sangrías, espacios) y crea los estilos de Word; vale para cualquier clase y paquetes. Se conservan: estructura y numeración, índices (campos TOC, F9 en Word), `\ref`/`\eqref`/`\pageref`/`\cref` como campos REF/PAGEREF, citas y bibliografía (BibTeX/biblatex), notas al pie, listas, tablas (bordes, celdas combinadas, cabecera repetida en `longtable`), ecuaciones como **ecuaciones editables de Word** (OMML), imágenes, código y colores. Expande las macros del documento y de los `.sty`/`.cls` del proyecto. Fórmulas con Cambria Math (la letra de fórmulas de todo Word: se ven también en tablas y ecuaciones numeradas); en celdas, las sencillas (`$D_{50}$`, `$\rho_s$`, números) salen como texto con esa letra y las complejas como ecuación; `\exp`, `\ln`… toman su argumento entre paréntesis o corchetes; cada `\[…\]` y cada línea de `align` es un solo bloque; numeración con los signos del documento (`[1]`, `(1)`…). Índice como campo TOC de Word con el aspecto del PDF en los estilos TOC 1…n (sigue igual tras F9). Nunca «??»: una etiqueta sin definir se enlaza a la más parecida o muestra su nombre; los rótulos usan el nombre que imprime el PDF. TikZ/pgfplots: cada figura se compila aparte (paquete preview) a alta resolución y se comprueba que su texto (ejes, valores) coincide con el del PDF; si no, se usa la del PDF a esa resolución. Portadas o cajas a medida entran como imagen del PDF. Páginas en blanco de `\newpage` con `\null`/`\mbox{}` también en Word; numeración de páginas leída del PDF (sin número en portada e índice, romanos, 1 donde empieza el texto) con una sección de Word por tramo. Tablas centradas según el PDF, sin partirse (salvo las largas), rótulo pegado y líneas continuas. Entiende el contexto del proyecto: rutas y tamaño real de las imágenes, color y grosor de las líneas de las tablas, `\cellcolor`/`\rowcolor`/`\arrayrulecolor` (también dentro de macros), separador decimal tal como sale en el PDF, cabecera de página (texto e imágenes), portadas con `\includepdf`, índices propios (`\@starttoc`) y `\fpeval`. Si el usuario redefine órdenes de estructura (`\section`, `\caption`…) se respeta su significado y el aspecto se mide en el PDF. También: celdas de tabla con solo una fórmula, `\includepdf[pages={1,3-5}]` (busca también en `\graphicspath`), `siunitx` con `output-decimal-marker={,}` (en `\sisetup` o como opción del paquete) y columnas `S`, `\cref` en el idioma que se le da a `cleveref` (no el de babel) y `\crefname`, `\makecell`/`\thead`/`\shortstack`, `threeparttable`, `subfiles` (solo el cuerpo del subarchivo), `adjustbox`, `wrapfigure`. Exporta en una **ventana con progreso** (pasos, porcentaje, tiempo, Cancelar) sin bloquear la app. Opciones de la ventana: PDF de `\includepdf` como imagen (150/300/600 ppp) u omitidos; resolución de las figuras TikZ (300/600/1200 ppp); un solo .docx o uno por archivo de `\input`/`\include` («nombre - archivo.docx»). Casilla opcional **Ayuda de IA**: Pyx compara cada fórmula, tabla y entrada de bibliografía de Word con el PDF compilado (textos, valores, cifras) y solo pasa a la IA del chat lo que no coincide, con el texto del PDF como referencia; cada corrección se reconvierte y se compara otra vez, y solo se queda si Word queda más igual (hasta dos rondas, diciéndole a la IA lo que ya probó); los avisos dicen qué se corrigió y qué sigue distinto; también propone equivalentes para las órdenes desconocidas. Si la IA falla, se guarda la conversión normal y el motivo va a los avisos; sin IA la exportación es completa. **Estilos (2.8.1)**: el panel de Estilos de Word trae siempre Título 1–6 (también niveles no usados), Normal, Título, Descripción, Texto de nota al pie, TDC 1–6, Bibliografía, Código, Cita, Strong y Emphasis, y cada estilo de párrafo lleva **fuente y tamaño explícitos** (lo que muestra «Modificar estilo»). Interlineado **exacto** de LaTeX en texto, notas, rótulos, bibliografía e índices (Word abriría las líneas según la letra: Latin Modern 1,42 em); los párrafos con fórmulas, imágenes o letra mayor pasan a «al menos» para no recortarse. Notas al pie con el `\footnotesize` real de la clase. Los avisos salen al terminar. El `.docx` es una copia: los cambios en Word no vuelven al `.pltx`.

Si la persona pide un Word: sugiérele *Archivo → Exportar → Word*; no hace falta pandoc.

## Archivos de configuración

Carpeta `config` junto al ejecutable (instalación de Windows) y, siempre, una copia en `%APPDATA%\Pyx` (Linux `~/.config/Pyx`). Se sincronizan por fecha al arrancar y antes de instalar una actualización, así que nada se pierde al actualizar:
`config.json`, `theme.css`, `templates/tables|figures|files/*.tex`, `macros.json`, `symbols.json`, `diccionario.txt`.

## Actualizaciones

Pyx busca nuevas versiones en GitHub (también la **misma versión publicada de nuevo** con arreglos: `pyx-update.json` lleva un número de compilación `build` y se anuncia como «corregida»), las descarga y comprueba su SHA-256 en segundo plano y las instala al cerrar (o «Reiniciar para actualizar»). Con la casilla «Instalarla sola en cuanto esté lista» (2.6), se instala sola cuando todo está guardado y no se está escribiendo. En Windows el instalador se descarga en `%LOCALAPPDATA%\Pyx\update`; si un antivirus lo bloquea («Acceso denegado», error 5), Pyx reintenta, prueba por el shell y, si no, ofrece la página de descargas.

## Estructura interna (para diagnosticar)

- Código: Tauri 2 (Rust, `src-tauri/src`) + SolidJS (`js/`). Compilación: `js/compile/compiler.js` (orquesta celdas, copias `.build.tex`, guardas) y `src-tauri/src/latex.rs` (motor, pasadas, motor en pausa, vigilante). Visor: `js/pdf/preview.js`; anotaciones `js/pdf/annotate.js`; reglas `js/pdf/rulers*.js(x)`. Excel: `src-tauri/src/sheets.rs` + `js/compile/sheets.js` + `js/compile/excel-format.js`. Comparar: `js/compile/latex-diff.js`.
- Carpeta de trabajo de cada proyecto: `%LOCALAPPDATA%\Pyx\build\<nombre>-<huella>\` (PDF, log, aux, SyncTeX, `.build.tex`, `pyx-mapas.json`). Nunca se editan los `.build.tex`.
- Guardas inyectadas antes de `\begin{document}`: paquetes que faltan, `\py` vacío, archivos que no existen → recuadro «No encontrado», PDFs ilegibles → recuadro, `\FloatBarrier` antes de cada sección, notas al margen, símbolos SVG.
