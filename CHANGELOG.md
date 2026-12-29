# Registro de cambios

El formato sigue [Keep a Changelog](https://keepachangelog.com/es-ES/1.1.0/).

## [Sin publicar]

### Corregido

- **Espacio perdido detrás de una magnitud con unidades**: `\py{sigma} y la
  admisible` salía «209.4 kPay la admisible» en el PDF, y lo mismo con un
  número en potencias de diez (`\py{}` o `\celda`).
- **Ejemplo «Handcalcs y unidades»**: con handcalcs 2 los datos salían
  desarrollados en vez de en columnas y las fórmulas mostraban `.to(u.kPa)`.
  Ahora se ve bien con handcalcs 2 y con la 1.

## [3.0.0] — 2026-12-29

### Corregido

- **Números viejos en el PDF al cambiar una celda**: Pyx solo vuelve a ejecutar
  las celdas a las que llega un cambio, y en algunos documentos se saltaba
  alguna. Pasaba cuando dos variables son la misma lista, tabla u objeto
  (`m = lista`, `for v in vigas: v.L = 5`), con métodos propios como `solve` o
  `apply`, con iteradores y funciones que recuerdan, al cambiar una opción de
  una librería (`handcalcs.set_option`, `plt.rcParams`, `pd.set_option`,
  `np.set_printoptions`, la precisión de `decimal`), cuando una celda lee un
  archivo que escribe otra, al cambiar celdas de sitio y con un `\py{}` que
  modifica datos (`\py{lista.pop()}`). El valor anterior se quedaba hasta
  *Recompilar desde cero*.
- **`\py{Mu()}` con el dato de otro capítulo**: si dos capítulos dan otro valor
  a la misma variable (`b = 0.30`, y más adelante `b = 0.40`), una función
  llamada en el primero usaba el valor del último. Ahora usa el que hay en su
  sitio, como ya hacía `\py{b}`.
- **Cuadernos vinculados (`\pynotebook`, `\pyfile`) con números viejos**: con
  Jupyter cerrado, al borrar o cambiar una celda del cuaderno podía seguir
  saliendo el valor que daba la celda anterior, sobre todo al volver a abrir
  Pyx. También se perdía un atributo puesto a una clase desde otra celda
  (`Viga.E = 210e3`), y si una celda del documento modificaba una lista o tabla
  del cuaderno, el cambio se aplicaba dos veces en la sesión siguiente. La
  primera vez que cambie un cuaderno guardado por una versión anterior se
  ejecutará entero. Y si un cuaderno o un capítulo se guardaba dos veces seguidas
  con el mismo tamaño (`L = 5` y enseguida `L = 6`), podía quedarse el primero,
  sobre todo en memorias USB y unidades de red.
- **Excel: fórmulas de libros guardados sin resultados** (los que escribe
  `openpyxl`, por ejemplo): un `SI` que evita una división entre cero daba
  error, las sumas encadenadas largas se quedaban sin valor, y
  `REDONDEAR.MAS`, `INDICE` con fila y columna, `SUMAPRODUCTO` con operaciones
  dentro, `BUSCARV`, `COINCIDIR` y `CONTAR.SI` con comodines podían fallar o
  dar otro número. Un error en una celda ahora llega a las que dependen de
  ella, como en Excel, y una referencia circular se avisa.
- **Excel: formatos de número que salían mal en `\celda`**: fracciones
  (`# ?/?`), condiciones (`[>100]`), miles y millones con decimales
  (`#,##0.0,`), exponentes de tres en tres (`##0.0E+0`), teléfonos y códigos
  (`000-000`), `General" m"`, décimas de segundo y horas negativas. Un formato
  que oculta los ceros (`0;-0;`) ya los oculta, y un número pequeño sin formato
  (0,0000123456) ya no pierde cifras.
- **Exportar a Word: el documento sale colocado como en el PDF**.
  - *Páginas*: cada párrafo, tabla, figura y título queda a la altura que tiene
    en el PDF. Las figuras flotantes van donde las puso LaTeX, y se respetan los
    huecos y los saltos de página.
  - *Encabezados y pies*: antes se perdían o se repetían iguales en todo el
    documento. Ahora llevan el capítulo o la sección de cada página, su número
    y el total como campos de Word, los filetes, los logos y las páginas
    distintas (portada, primera de capítulo, pares e impares).
  - *Condiciones y contadores*: con `\ifdraft … \else … \fi`, `\ifthenelse`,
    `\foreach` o contadores propios salían las dos ramas, o ninguna. Sale la que
    imprime LaTeX.
  - *Cajas*: `tcolorbox`, `\fbox`, `\colorbox` y `\fcolorbox` conservan ancho,
    color, marco y márgenes, y el texto de dentro no toma el color del título.
  - *Títulos*: los números en otro color, los filetes debajo y los títulos con
    `\LaTeX` se reconocen. Un título podía salir con una frase del texto dentro.
  - *Listas*: los números quedan alineados y con su color.
  - *Referencias*: con dos `\label` en un mismo capítulo, una quedaba vacía.
  - *Unidades*: «25 kPa» es texto normal, con su espacio fino.
  - *Letra*: la de LaTeX (Latin Modern) va dentro del .docx. Word no la tiene y
    ponía otra más ancha, con lo que cambiaban las líneas y las páginas.
  - *Líneas*: cada párrafo ocupa las mismas líneas que en el PDF. Donde Word
    cortaba distinto, sobraba o faltaba una y se corría todo lo de detrás.
  - *Tablas*: las filas miden lo que en LaTeX (salían un 5 % más altas) y la
    cabecera de una `longtable` conserva el aire de su filete.
  - *Código*: la caja ocupa el ancho del texto, los comentarios separados del
    código conservan su color y un bloque largo se parte entre páginas.
  - *Idioma*: con `\setdefaultlanguage` o `main=spanish` el documento salía en
    inglés y Word subrayaba todo el texto.
  - *Acentos*: en un documento sin `\usepackage[T1]{fontenc}` el PDF guarda
    «´o» en vez de «ó», y no se reconocía ningún título ni párrafo con tilde.
  - *Índices*: los títulos largos, los números de página en romanos y los
    niveles que no se imprimen ya no lo descolocan.
  - *Cartas, exámenes, currículums (`moderncv`), artículos con varios autores,
    novelas (`memoir`)*: salían a medias, porque sus órdenes propias se
    ignoraban. También la letra capitular y las citas de principio de capítulo.
  - *Fórmulas*: el paquete `physics` (`\dv`, `\norm`, `\qty`…) no imprimía
    nada; los números de ecuación a la izquierda se perdían, y un `\text{}`
    dentro de una fórmula dejaba el archivo fuera de la norma de Word.
  - *Figuras*: `wrapfigure` conserva el texto alrededor, los dibujos `\tikz` en
    línea ya no desaparecen y una referencia a una subfigura dice «2b», no «b».
  - *Código*: con números de línea, cada uno queda en el margen.
  - *Páginas en blanco*: las que LaTeX deja para empezar en impar. Los capítulos
    abren siempre en página derecha, aunque luego cambies el texto en Word.
  - *Interlineado*: una tesis con `\onehalfspacing` podía salir a un espacio, y
    la portada saltar a la página siguiente.
  - *Viñetas*: el cuadradito de las listas en español salía como un punto.
  - *Sangría*: cada párrafo lleva sangría, o no, como en el PDF.
  - *Apéndices y encabezados*: el apéndice de `memoir` conserva su letra,
    y el encabezado, el número del capítulo.
  - *Cuelgue*: redefinir `\textbf` a partir de su copia (`\let\viejo\textbf`)
    dejaba la exportación dando vueltas sin fin.
  - *Documentos con errores*: una llave de más dentro de una tabla, un entorno
    mal escrito o un `figure*` dentro de una celda impedían exportar. Probado
    con unos 15.000 documentos estropeados al azar.
  - *Si no compila*: lo dice y mide el aspecto en el último PDF bueno. Antes
    podía tomar el de otro documento abierto antes, sin avisar.
  - *Un .docx por archivo*: dos capítulos con el mismo nombre en carpetas
    distintas se escribían uno encima del otro.
  - *Tamaño*: el archivo va comprimido; una tesis ocupa la tercera parte.
- **Exportar el PDF guarda lo que hay escrito ahora**: copiaba el último PDF
  compilado, aunque hubieras cambiado el texto después, o el de otro documento
  si era el que estaba en el visor. Ahora compila antes lo que haga falta, y si
  no compila pregunta.
- **Guardar una imagen** la escribe en su formato: un JPEG o un SVG se guardaba
  con la extensión `.png`, y otros programas no lo abrían.
- **Números con ruido en `\py{}`**: una lista o un diccionario salía como lo
  escribe Python (`0.30000000000000004`, `np.float64(1.5)`), y `tex()` hacía lo
  mismo con números, matrices y magnitudes con unidades. Ahora siguen la misma
  regla que un número suelto. `tex(…, prec=2)` respeta los decimales también con
  `numpy.float32`, `sympy` y `pint`, y no escribe `-0.00`.
- **Tablas de pandas**: las fechas sin hora salen sin `00:00:00`; un `%`, `_` o
  `&` en un texto o en un título ya no rompe la tabla con `tabletex`; un número
  muy pequeño ya no sale como `0.000000`; y `tabletex` funciona aunque falte
  `jinja2` en ese Python.
- **`\py{funcion}` sin paréntesis** (o un objeto sin texto propio) avisa en
  *Problemas* en vez de escribir `<function … at 0x7f…>` en el PDF.
- **Comparar versiones** no daba PDF (o lo daba con errores) si el texto
  cambiado tenía unidades de `siunitx`, citas, `\verb`, `\textcolor`, una
  dirección con `%`, un comentario al final de la línea o una celda de Python
  pegada a otro texto.
- **Nombrar `\begin{verbatim}` en un comentario o en un `\verb|…|`**, o abrirlo
  y cerrarlo en la misma línea, hacía que Pyx tomara el resto del documento por
  código y dejara sin valor los `\py{}`. Lo que se enseña con `\lstinline` o
  `\mintinline` ya no se calcula, y un `\pyif` con una llave de menos no apaga
  los que vienen detrás.
- **Editar tablas**: una primera celda escrita entre llaves (`{\bfseries Total}`)
  o corchetes detrás de `\hline` se tomaba por parte de la línea y la celda salía
  vacía en el visor.

### Cambiado

- **Pyx solo necesita Python**: *Preparar Pyx* instala Python a secas, sin
  elegir bibliotecas por ti. Las que use un documento las instalas tú, con el
  botón **Instalar** de la celda que las pide (que ahora también sale con
  `pd.read_excel` si falta `openpyxl`) o con `pip install` en la terminal. Lo
  que ya tengas instalado no se toca.
- **handcalcs 1 o 2, la que tengas**: `%%render` compone el cálculo con
  cualquiera de las dos, y un documento con `import handcalcs.render` funciona
  igual con la 2. Con la 2 no hace falta IPython.
- **Arranque sin parón**: preparar el corrector ortográfico dejaba la ventana
  quieta casi un segundo y ocupaba 50 MB. Ahora tarda unas 14 veces menos y ocupa
  6 MB, con las mismas palabras aceptadas y rechazadas (comprobado con las
  780.000 formas de los dos diccionarios).

## [2.9.0] — 2026-12-23

### Añadido

- **Editar las tablas desde el visor**: pulsa una celda en el PDF y aparece una
  barra como la de Word: escribe el texto de la celda, añade o quita filas y
  columnas, alinea a la izquierda, al centro o a la derecha y pon líneas. El
  código se cambia solo y el PDF se actualiza. `Intro` guarda, `Tab` pasa a la
  celda siguiente (en la última añade una fila) y `Ctrl+Z` deshace. Funciona
  también con el visor ampliado, en su ventana aparte y con tablas de otros
  archivos del proyecto. Se activa o desactiva en *Configuración → Visor PDF →
  Tablas*. Las tablas que escribe Python y las giradas se editan en el código.
- **Botones de tabla de la cinta más cuidadosos**: al añadir o quitar filas y
  columnas respetan las celdas combinadas y las líneas parciales, y al alinear
  una columna con ancho fijo conserva su ancho.
- **Chat con IA, también con tu clave**: además de los modelos locales, el
  chat funciona con Claude, OpenAI, Gemini, Mistral y OpenRouter. Guarda una
  clave por proveedor y ofrece la lista de modelos.
- **Pedir a la IA desde el documento**: clic derecho sobre una selección →
  «Pedir a la IA sobre la selección…», y peticiones rápidas en el chat para
  mejorar lo seleccionado, arreglar errores, revisar la celda o resumir.
- **Insertar lo que responde la IA**: cada bloque de código trae «Insertar»,
  que lo pone en el cursor como un cambio marcado, y «Copiar».
- **Pestañas en ventanas independientes**: arrastra una pestaña fuera de Pyx (o
  clic derecho → «Abrir en una ventana nueva», `Ctrl+Alt+Mayús+W`, o el botón
  de la cinta *Ver*) y se convierte en una ventana aparte, que puedes llevar a
  otro monitor. Es el mismo documento: se escribe, se deshace, se ejecutan las
  celdas y se compila igual. La ventana lleva la misma barra que Pyx, reducida
  al nombre del archivo y al estado de la compilación. Al cerrarla, la pestaña
  vuelve a Pyx.
- **Historial de cambios de todos los archivos**: un panel nuevo en la barra
  lateral (Ctrl+Mayús+H) con la línea del tiempo del proyecto: qué archivo
  cambió, cuándo, cuántas líneas y cuál fue la primera, también en los `.sty`,
  preámbulos, `.bib`, capítulos y gráficos, y aunque el cambio se hiciera con
  otro programa. Al pulsar un cambio se ve **lo que había antes y lo que hay
  ahora**, con las palabras distintas marcadas, y se puede **volver a esa
  versión solo en ese archivo**: los demás no se tocan, y lo que decía queda
  también en el historial. Sirve para recuperar un archivo borrado, dice qué
  cambios hizo la IA y, en una sesión compartida, quién hizo cada uno.
- **Recordar u olvidar la sesión**: en *Configuración → General → Sesión*, «Al
  abrir Pyx» deja elegir entre **continuar donde lo dejaste** (los documentos y
  la carpeta de la última vez) y **empezar de cero**. Antes la carpeta del
  proyecto volvía siempre, aunque la sesión estuviera desactivada.
- **Lápiz y rotulador rectos con Mayús**: con Mayús pulsada el trazo sale
  recto en cualquier dirección, y se clava en horizontal, vertical o 45° si
  casi lo está. Se puede pulsar a mitad del trazo.
- **Un clic con el lápiz o el rotulador deja un punto**; antes no hacía nada.
- **Las reglas miden lo que trazas**: junto al puntero se ve la distancia y el
  ángulo mientras dibujas, también en los arcos del transportador. Con Mayús,
  el trazo empieza y acaba en rayas de la graduación.
- **Marcas transversales con la regla**: empieza junto al borde y tira hacia
  fuera; la marca sale perpendicular y en la raya más próxima. Al acercar el
  lápiz a la regla se lee en qué medida caería.
- **Menú Archivo como el de Word**: *Archivo* abre una página completa con los
  comandos a la izquierda. *Inicio* y *Abrir* muestran los documentos y carpetas
  recientes, con buscador; *Información*, los datos del documento y la
  comparación de versiones; *Exportar* reúne el PDF y Word. Se abre con Alt+F,
  se recorre con las flechas y se cierra con Esc.
- **Un atajo de teclado para cada herramienta**: antes solo unas cuantas
  acciones tenían atajo, y los de negrita, cursiva, comentar, marcadores o
  macros no se podían cambiar. Ahora toda la cinta, la barra del visor, las
  herramientas de anotación y cada opción de los menús de LaTeX (secciones,
  referencias, entornos, símbolos…) están en *Configuración → Atajos de
  teclado*, con su combinación a la vista en la propia herramienta. El
  buscador de Configuración encuentra un atajo por el nombre de la
  herramienta o por la combinación, y la paleta de comandos las ofrece todas.
- **Comentarios del visor como los del Acrobat clásico**: un icono pequeño y un
  bocadillo discreto con su fecha. Al pasar por el icono se lee, un clic lo
  deja abierto y otro lo pliega. **Nunca se sale de la página**, tampoco en los
  márgenes ni en las esquinas.
- **Comentar una selección**: con la herramienta «Comentario», el texto que
  selecciones queda resaltado y el comentario, unido a él. Al recompilar, los
  resaltados, subrayados, tachados y comentarios **siguen a sus palabras**
  aunque el texto se haya movido, también a la página de al lado.
- **Lista de comentarios** (`Alt+L`) junto al PDF: lleva a cada uno y permite
  responder, editar, marcar como hecho o borrar. El ojo de la lista
  (`Alt+V`) los oculta o los muestra en las páginas.
- **La copia anotada del PDF lleva comentarios de verdad**: Acrobat y otros
  lectores los muestran en su propia lista, con las respuestas.

### Mejorado

- **La IA conoce lo que tienes delante**: el chat recibe el texto del
  documento junto a tu petición, y con Ollama se le reserva memoria
  suficiente. Antes Ollama recortaba el documento sin avisar y el modelo
  contestaba a ciegas. La memoria se puede cambiar en los ajustes del chat.
- **Respuestas mucho más rápidas en Ollama**: el modelo ya no se pasa minutos
  «pensando» salvo que lo actives.
- **Exportar a Word, con cualquier estilo y estructura de documento**:
  - **Proyectos repartidos en archivos**: capítulos en carpetas, subarchivos,
    clases y paquetes propios que cargan otros, imágenes con su ruta por
    capítulo. Antes se perdían trozos o salían órdenes sin convertir.
  - **Tablas**: anchos de columna, altura de las filas, espacio de las celdas,
    reglas y colores se toman del PDF. Se entienden `tblr` (tabularray),
    celdas combinadas en las dos direcciones, notas, columnas decimales y
    tablas largas o giradas, y dos tablas seguidas ya no se juntan en una.
  - **Espacios**: el interlineado, el aire entre párrafos, títulos, listas,
    tablas y figuras, y las portadas salen con las medidas del PDF.
  - **Páginas apaisadas, dos o más columnas, artículos tipo IEEE, libros a
    doble cara y presentaciones beamer** conservan su forma en Word.
- **La IA de la exportación a Word solo interviene en lo que de verdad falla**:
  las tablas bien convertidas ya no se le envían por error. Pregunta en partes
  pequeñas, que caben en un modelo local, y una respuesta mala ya no estropea
  las demás: cada propuesta se comprueba con el PDF y solo se queda si mejora.
  Si el modelo no contesta o falla, el documento se guarda igualmente y se
  explica el motivo. Además no se vuelve a leer todo el proyecto en cada ronda.

### Corregido

- **Modelos locales que piensan en voz alta** (el qwen3:4b actual de Ollama):
  su razonamiento salía entero en el chat, acabado en `</think>`. Ya no.
- **La IA no podía cambiar una frase partida en dos líneas** del documento.
- **En inglés quedaban textos en español** en las celdas: «Instalar…»,
  «desactualizado», «salida oculta» o los nombres de las macros de fábrica.
- **Gráficas de Python con el LaTeX que instala Pyx**: en un equipo sin LaTeX,
  donde Pyx prepara Tectonic, un documento con una imagen (como el ejemplo de
  la memoria de cálculo) terminaba con «Undefined control sequence» y sin PDF.
- **Errores del chat con IA**: se quedaba bloqueado tras un fallo o al detener
  una respuesta, repetía la misma acción sin fin y mostraba errores técnicos.
  Ahora explica qué ha pasado, ofrece «Reintentar» y se detiene al momento,
  también si la IA estaba ejecutando una celda o compilando.
- **Ediciones de la IA que fallaban o estropeaban el texto**: órdenes como
  `\frac` o `\beta` podían llegar rotas, y un espacio distinto impedía el
  cambio. Ahora se corrigen, y la IA ve cómo ha quedado lo que edita.
- **Conectar una IA no pierde su configuración**: si el archivo de la otra app
  no se puede leer, Pyx no lo toca.
- **El PDF ya no se apaga al abrir un archivo auxiliar**: un `.sty`, un `.bib`,
  un gráfico en `.tex` o `.tikz` o cualquier otro archivo del proyecto dejan el
  PDF del documento en el visor; solo cambia al pasar a otro proyecto. Además,
  guardarlos o compilarlos compila **el documento que los usa**, aunque sea a
  través de otros archivos, en vez de intentar componer el `.sty` o el `.bib`.
- **Reglas al alejar el zoom**: los números se amontonaban y los grados de la
  escuadra y del transportador se quedaban con el tamaño anterior, fuera del
  instrumento. Ahora la numeración pasa de 1 en 1 a 2 en 2, 5 en 5… según el
  espacio.
- **Pellizcar con dos dedos mientras dibujas** ya no deja una marca suelta.
- **Anotaciones al recompilar**: ya no se pierde el deshacer ni el comentario
  que se estaba escribiendo.
- **Doble clic con una herramienta de texto del visor** selecciona la palabra;
  antes abría la lupa.
- **El modo noche del visor ya no cambia las imágenes**: las fotos, las capturas
  y las gráficas insertadas como imagen se ven con sus colores de siempre, con
  sus blancos, negros y grises; solo se oscurece la página. Una página
  escaneada entera sí se oscurece, porque ahí la imagen es el papel. La lupa
  hace lo mismo, y ya no sale dentro de un cuadrado gris.
- **Atajos que hacían dos cosas**: una combinación asignada a una herramienta
  también ejecutaba la que el editor tuviera de fábrica. Ahora solo hace lo
  elegido, y si ya era de otra herramienta pasa a la nueva y se avisa.
- **Letras que se quedaban sin escribir**: se podía asignar una letra suelta
  como atajo y dejaba de poder teclearse.
- **Paleta de comandos**: «Ejecutar la celda actual», «Ejecutar celda y
  avanzar» y «Nueva celda Python» no hacían nada desde la paleta.
- **«Compilado» en verde con una celda que había fallado**: si a Python le
  faltaba una librería, el PDF salía sin sus valores y la barra de estado decía
  que todo iba bien. Ahora dice «Compilado con errores» y cuál es el primero.
- **Los proyectos de ejemplo venían vacíos** en los instaladores publicados:
  estaban los datos, los cuadernos y los estilos, pero no los documentos
  `.pltx`. Ahora se instalan completos, en español y en inglés.
- **La configuración se perdía al reinstalar o al borrarse los datos de la
  ventana**: en vez de recuperar los ajustes, los atajos y las claves de IA de
  `config.json`, Pyx arrancaba con los de fábrica y los guardaba encima.
- **Una gráfica que no se podía dibujar desaparecía sin aviso**, y con ella
  las siguientes de la celda (por ejemplo, por una fórmula mal escrita en el
  título). Ahora la celda dice cuál es y por qué, y muestra las demás.
- **El kernel se quedaba colgado** si una celda cambiaba `json.dumps`.
- **El archivo que abrías con doble clic no aparecía** cuando Pyx recuperaba la
  configuración en ese mismo arranque.
- **`import handcalcs.render` fallaba en un Python recién preparado**: la
  versión 2 de handcalcs ya no lo tiene, y Pyx instalaba la última. Ahora
  instala la versión 1, que es la que usan los documentos. Si ya tenías la 2, o
  te falta IPython, la celda lo explica y su botón «Instalar» lo arregla.

### Eliminado

- **Botón de Word en Inicio**: exportar a Word está en *Archivo → Exportar*.
- **Versión para macOS**: Pyx se publica para Windows y Linux.

## [2.8.1] — 2026-12-12

### Añadido

- **`\celda` sigue a su celda siempre**: si borras o añades filas o columnas
  en Excel, o cortas la celda y la pegas en otro sitio de la hoja, Pyx
  encuentra dónde está ahora y **reescribe la referencia en tu código**
  (`\celda{D44}` pasa a `\celda{D43}`), en todos los archivos del proyecto,
  abiertos o no. Ya no hace falta revisar cada `\celda` a mano después de
  cambiar el Excel. Pyx recuerda de cada celda su valor, el rótulo de su fila
  y la cabecera de su columna, y la vuelve a encontrar aunque la hoja sea
  grande y el cambio pequeño. Además, al **guardar el libro en Excel** el
  documento se compila solo y las referencias se actualizan en el momento,
  aunque no tengas activada la compilación al escribir.
- **Guardar el PDF automáticamente**: nueva opción en *Configuración →
  Compilación → El PDF*: «Guardar el PDF junto al documento al compilar».
  Activada, cada compilación deja `documento.pdf` junto a tu `.pltx`/`.tex`;
  desactivada (por defecto), todo sigue como antes: lo descargas desde el
  visor.

### Mejorado

- **Word: todos los estilos en el panel de Estilos**: el `.docx` trae siempre
  Título 1 a Título 6 (también los niveles que tu documento no usa), Strong,
  Emphasis y el resto de estilos de texto, y cada estilo de párrafo dice su
  **letra y su tamaño** de forma explícita, así que en Word puedes abrir
  «Modificar estilo» y ver y cambiar los valores reales.
- **Word: interlineado y tamaños como en el PDF**: el texto, las notas al pie,
  los pies de figura, la bibliografía y los índices usan el **interlineado
  exacto de LaTeX** (antes Word lo abría según la letra; con Latin Modern,
  15,6 pt donde LaTeX pone 13,6 pt). Los párrafos con fórmulas, imágenes o
  letra más grande se abren lo necesario, así que nada se recorta. Las notas
  al pie usan el `\footnotesize` real de la clase (9 pt con cuerpo de 11 pt).
  Comprobado con artículos, informes, libros, KOMA-Script y un trabajo real.

### Corregido

- Word: una `\part` y una `\section` en el mismo nivel ya no crean dos
  estilos «Título 1».

## [2.8.0] — 2026-12-11

### Añadido

- **Guardar como Word (.docx)**: botón **Word** en Inicio (grupo Compilación)
  y en Archivo, y el tipo «Documento de Word» en **Guardar como**. Pyx compila
  el documento y lo convierte solo, sin plantillas: toma el aspecto de tu PDF
  (márgenes, tamaño de página, fuentes, tamaños, colores, sangrías y espacios)
  y crea los estilos de Word a partir de él, así que vale para cualquier clase,
  paquete o estilo que uses. Se conservan la estructura (partes, capítulos,
  secciones, apéndices), los índices general, de figuras y de tablas (como
  campos de Word que se actualizan), las referencias cruzadas a secciones,
  figuras, tablas y ecuaciones (como enlaces vivos), las citas y la
  bibliografía, las notas al pie, las listas, las tablas (también las largas y
  las de celdas combinadas), las ecuaciones como **ecuaciones editables de
  Word**, las imágenes y el código. Lo que Word no sabe dibujar entra como
  imagen: cada figura TikZ/pgfplots se **compila aparte, entera y a alta
  resolución** (600 ppp por defecto), y Pyx comprueba que muestra los mismos
  datos que tu PDF (ejes, etiquetas, valores); si no coinciden, usa la del
  propio PDF dibujada a esa resolución. Tus macros y los `.sty`/`.cls` de tu
  proyecto se expanden antes de convertir.
- **Fórmulas que se ven en cualquier Word**: las ecuaciones usan Cambria
  Math, la letra de fórmulas que trae todo Word, así que se ven también dentro
  de las tablas y en las ecuaciones numeradas; `\exp`, `\ln`, `\sin`… toman
  su argumento entre paréntesis o corchetes como una función de Word; cada
  ecuación de `\[ … \]` o cada línea de un `align` es un solo bloque; la
  numeración usa los signos que tenga tu documento (`[1]`, `(1)`…) y su misma
  posición; los espacios finos (`\,`) se conservan. En las celdas de tabla,
  las fórmulas sencillas (`$D_{50}$`, `$\rho_s$`, `$24{,}45$`) salen como
  texto con la letra y la cursiva de las fórmulas, y las complejas
  (fracciones, raíces) como ecuación de Word.
- **Páginas como en el PDF**: las páginas en blanco que crea `\newpage` con
  `\null` o `\mbox{}` (como un `\blankpage`) también están en Word, y la
  numeración se lee del PDF: sin número en la portada y el índice, romanos
  si los hay y el 1 donde empieza el texto, con una sección de Word por cada
  tramo.
- **Tablas como en el PDF**: centradas donde el PDF las centra aunque el
  código no lo diga, sin partirse entre páginas (salvo las largas) y con el
  rótulo pegado a ellas, y con las líneas verticales y horizontales
  continuas.
- **Índice nativo de Word con el aspecto de tu LaTeX**: el índice es un campo
  TOC de Word (se actualiza con F9) y su aspecto (sangrías, puntos, números de
  página) vive en los estilos TOC 1, TOC 2…, medidos en tu PDF, así que sigue
  igual tras actualizarlo. Entran también las entradas con fórmulas en el
  título y las tablas o figuras que tu índice mezcle con las secciones.
- **Referencias que nunca salen como «??»**: si una etiqueta no está definida,
  se enlaza a la más parecida (con un aviso) o se muestra su nombre.
- **Rótulos con el nombre de tu PDF**: «Tabla 2», «Cuadro 2», «T-2»… según
  lo que imprima tu documento.
- **Ventana de exportación a Word**: la app no se bloquea mientras exporta.
  Una ventana enseña cada paso (leer el proyecto, medir el PDF, imágenes,
  recortes, convertir, generar), el porcentaje y el tiempo, y deja
  **Cancelar**. Al terminar lista los avisos (imágenes que faltan,
  referencias sin definir, órdenes que no conoce).
- **Opciones de la exportación**: los PDF incluidos con `\includepdf` (una
  portada, un anexo) entran como imagen a 150, 300 o 600 ppp, o se dejan
  fuera; la resolución de las figuras TikZ (300, 600 o 1200 ppp); y, si el
  documento reúne varios `.tex`/`.pltx` con `\input` o `\include`, **un solo
  Word o uno por archivo** («nombre - archivo.docx»).
- **Ayuda opcional de IA al exportar, comprobada con el PDF**: una casilla en
  esa ventana. Pyx compara **cada fórmula, tabla y entrada de la
  bibliografía** de Word con tu PDF compilado (textos, valores y cifras) y
  solo le pasa a la IA que tengas configurada en el chat (local o de un
  proveedor) lo que **no coincide**, con el texto del PDF como referencia. Cada
  corrección que propone se vuelve a convertir y a comparar con el PDF, y
  **solo se queda si Word queda más igual**; lo que siga distinto se le vuelve
  a pedir, diciéndole qué probó y qué salió (hasta dos rondas). Al final, los
  avisos dicen cuántos elementos se corrigieron y cuáles siguen sin
  coincidir. Las instrucciones son cortas y estrictas para que también las
  sigan los modelos locales pequeños. También propone equivalentes para las
  órdenes de tu proyecto que no reconoce. Si la IA falla o no responde a
  tiempo, se guarda la conversión normal y se explica el motivo.
- **El exportador entiende el contexto del proyecto**: lee las rutas de las
  imágenes y su tamaño real en el PDF; el color y el grosor de las líneas de
  las tablas, el color de celdas y filas (`\cellcolor`, `\rowcolor`,
  `\arrayrulecolor`), también dentro de tus macros; el separador decimal tal
  como sale en el PDF; la cabecera de página (texto e imágenes, como un logo);
  las portadas con `\includepdf`; los índices propios (`\@starttoc`); y
  cálculos como `\fpeval`. Si redefines órdenes de estructura (`\section`,
  `\caption`…) se respeta su significado y el aspecto se mide en el PDF.
- **Más estructuras y paquetes en Word**: celdas de tabla que solo tienen una
  fórmula (se veían vacías), `\includepdf` con `pages={1,3-5}` y PDF en las
  carpetas de `\graphicspath`, `siunitx` con `output-decimal-marker={,}` y
  columnas `S`, `\cref` en el idioma de `cleveref` y con `\crefname`,
  `\makecell`/`\thead`/`\shortstack` con sus saltos de línea, notas de
  `threeparttable`, `subfiles` (cada subarchivo aporta solo su cuerpo),
  `adjustbox`, `wrapfigure` y títulos o rótulos que repiten palabras del texto.
- **Subskill para exportar a Word con tu IA**: la guía para IAs que trae Pyx
  (y la de la web) incluye `referencia/word-con-ia.md`, también disponible
  con `pyx_guide` (tema «word») desde el servidor MCP. Si le pides a tu IA
  «pásame esto a Word», interpreta qué quieres, **lee todo el proyecto**
  (documento raíz, capítulos, `.sty`, `.aux`, `.bbl`, el PDF compilado),
  hace la conversión sobre una copia y **la revisa contra el PDF** (texto,
  números, recuentos y página a página) hasta que coincida.
- **Corrector sin conexión con un solo archivo, `diccionario.txt`**: tus
  palabras, las reglas de gramática en español e inglés (las de Pyx y las
  tuyas) y los avisos desactivados. Configuración → Comprobación del lenguaje →
  **Abrir diccionario.txt** lo abre en Pyx; cada regla es una línea
  `expresión => corrección | explicación`. Reglas nuevas: dequeísmo, «haber
  si», «echo»/«hecho», «haiga», «dijistes», than/then, could of, a/an…

### Cambiado

- **Código partido en módulos más pequeños**, en Rust (LaTeX, comandos, hojas
  de cálculo, IA, actualizaciones) y en JavaScript (compilador, visor PDF,
  celdas, kernel de Python, puente LaTeX, sesiones compartidas,
  Configuración). La app hace lo mismo; el código es más fácil de mantener.

### Corregido

- **Exportar a Word fallaba con «S.destroy is not a function»** y, por el
  mismo motivo, la portada incluida con `\includepdf` no salía.

## [2.7.1] — 2026-12-10

Versión de mantenimiento: la app hace lo mismo y se ve igual; por dentro está
más limpia, más ligera y al día.

### Cambiado

- **Dependencias al día**: Vite 8, Vitest 5, Tauri 2.13, CodeMirror, KaTeX
  0.19, pdf.js, jsdom 31; en Rust zip 9, quick-xml 0.42 y sha2 0.11. La
  compilación de las versiones publicadas usa Node 24 (la 20 ya no tiene
  soporte).
- **Arranque más ligero**: la librería de sesiones compartidas (Yjs) ya no se
  carga al abrir Pyx, solo cuando empiezas o te unes a una sesión.
- **Código más ordenado**: fuera funciones y exportaciones que nadie usaba, dos
  dependencias sobrantes (`@tauri-apps/plugin-fs`, `codemirror`) y el plugin de
  archivos de Tauri, que se cargaba sin usarse; el código repetido (arrastrar
  los diálogos, el cursor con nombre de la IA y de los colaboradores, la
  carpeta del proyecto) vive ahora en un solo sitio. Rust sin avisos de clippy
  en Linux y Windows.

## [2.7.0] — 2026-12-10

### Añadido

- **Conector de IA automático** (Inicio → IA → Conectar IA, Ctrl+Alt+M). Eliges
  tu asistente y pulsas «Conectar y abrir»: Pyx se escribe en la configuración
  de esa app (guardando una copia de la anterior) y la abre, sin que nadie
  toque archivos. Claude (se reinicia si estaba abierto), ChatGPT a través de
  Codex, Claude Code, Gemini CLI, Cursor, VS Code · Copilot, Windsurf,
  LM Studio, Jan y AnythingLLM. Cada tarjeta dice si la app está instalada y
  conectada; «Desconectar» quita a Pyx de ella. Si la IA llama con Pyx
  cerrado, Pyx se abre solo.
- **Chat con modelos locales dentro de Pyx** (Inicio → IA → Chat, Ctrl+Alt+A):
  detecta Ollama, LM Studio, Jan, GPT4All, KoboldCpp, text-generation-webui,
  vLLM, llama.cpp, LocalAI, LiteLLM o Msty en marcha (o los inicia si están
  instalados), y vale cualquier servidor compatible con la API de OpenAI, también
  remoto con su clave. El modelo usa las mismas herramientas que Claude: lee,
  edita, compila y ejecuta Python.
- **Edición simultánea con la IA**: mientras escribes, la IA edita el mismo
  documento. Se ve su cursor con su nombre y color, el texto nuevo resaltado,
  el quitado tachado y una barra en el margen. Los documentos se abren en
  segundo plano sin cambiarte de pestaña. «Localizar» (Ctrl+Alt+J) te lleva a
  donde está; Ctrl+Alt+K oculta o muestra las marcas; cada cambio se acepta o
  se revierte con el clic derecho, o todos a la vez desde la barra de estado.
  Los cambios de la IA no se mezclan con tu Ctrl+Z. `write_document` solo
  marca las líneas que cambian.
- **Configuración → General → «Mostrar el conector de IA»**: desactivado,
  desaparecen el grupo IA, el panel de chat, sus atajos y sus comandos, y el
  servidor se apaga.
- **La IA entiende el proyecto entero**: herramientas MCP nuevas
  `pyx_context` (documento, cursor, el texto seleccionado, la celda y la
  sección donde estás, los errores), `get_log` (el registro de compilación,
  solo errores si se quiere), `list_cells` (celdas con su código y su salida),
  `point_at` (lleva su cursor a una línea con una nota), `pyx_app` (dónde
  están el manual, los ejemplos y la carpeta de configuración, que puede leer y
  editar) y `pyx_guide` (la guía de sintaxis y funciones). «Mejora la redacción
  de lo seleccionado» o «revisa la celda 3» funcionan sin explicar nada más.
- **Guía de Pyx incluida en la instalación** (`skill/`): el chat con modelos
  locales la estudia en el primer mensaje y cada mensaje lleva el contexto
  actual, para que no invente la sintaxis.
- **Autocompletado de Python que entiende el código**, también sin kernel:
  dentro de `print(▮` salen tus variables con su tipo; tras `np.`, `df.`, `ax.`
  o una cadena, sus funciones y métodos; en `plt.plot(x, y, ▮` los argumentos
  `label=`, `color=`…; también los parámetros de tus propias funciones. La
  lista se abre al escribir `(` o `,`.
- **Sugerencias ordenadas por probabilidad** en Python y en LaTeX: lo más usado
  en general, lo que más usa tu proyecto y lo que tú eliges (Pyx lo recuerda)
  sube al principio; `pr` → `print`, `\se` → `\section`.
- **Panel lateral redimensionable**: arrastra su borde derecho (doble clic:
  ancho normal). Se recuerda.
- **Visor**: un solo botón de ajuste con dos posiciones (como el visor de
  Google: página entera ↔ ancho), y al ajustar la página llega al borde, sin el
  marco gris. Antes de la primera compilación, una portada discreta con el
  logo de Pyx, el mismo fondo que la página de inicio (#EFEFEF / #1A1A1A) y un
  botón Compilar sin relleno.

### Corregido

- **La pantalla temblaba al seleccionar texto**: al arrastrar sobre
  símbolos dibujados (`\textbackslash`, `\ldots`, `\euro`…) cada uno volvía a
  su comando, la línea cambiaba de ancho y la vista subía y bajaba. Ahora solo
  el cursor sin selección muestra el comando. Con «Desplazamiento suave»
  activado, el arrastre ya no se pelea con la animación.
- Las celdas de Python tocaban el borde derecho del editor: ahora tienen
  margen.
- El botón Enviar del chat es una flecha dentro de la caja, como en ChatGPT o
  Claude.

### Quitado

- El módulo de gráficos de la 2.6 (Inicio → Gráfico, archivos `.tikz` de Pyx,
  `grafico()` en Python y sus herramientas MCP). Los `.tikz` siguen siendo
  pgfplots normal y compilan con `\input`.

## [2.6.0] — 2026-12-04

### Añadido

- **Módulo de gráficos** (Inicio → Gráfico, Ctrl+Alt+G). Un gráfico es un solo
  archivo `.tikz` con pgfplots normal: se usa con `\input{grafico.tikz}` en
  Pyx, en TeXstudio o en Overleaf, y se pasa a otra persona tal cual. Al
  abrirlo en Pyx, el visor de PDF se convierte en su espacio de trabajo:
  - **Crear**, como en GeoGebra: `f(x) = m x^2 - 3`, deslizadores, puntos,
    datos (también de Excel), ajustes (`Ajuste(datos, lineal)`), derivadas,
    tangentes, integrales; zoom con la rueda y arrastre.
  - **Calcar** gráficos antiguos escaneados: imagen, página de un PDF o
    portapapeles; calibración por dos puntos de cada eje o por la cuadrícula
    (también ejes logarítmicos); la curva se sigue por su color, salta las
    etiquetas que la tapan y dice su incertidumbre; comprobación de la
    desviación sobre el original, con cortina y superposición.
  - **Consultar**: y en un x, x en un y, y en un ábaco el valor entre curvas
    para un parámetro no dibujado (sin extrapolar si no se pide), con su
    incertidumbre; análisis (raíces, extremos, cortes) y consultas por lotes.
  - **Estilo**: estilos de la casa (Configuración) separados del contenido;
    cambiar uno cambia todos los gráficos en la siguiente compilación.
  - Desde Python: `from pyx import grafico; g = grafico("graficos/abaco.tikz");
    g.y(3.2, p=125)` da los mismos números que la app.
- **Servidor MCP** (Inicio → Conectar IA, Ctrl+Alt+M): Claude, ChatGPT/Codex
  u otros asistentes leen y editan los documentos, compilan, ven los
  problemas, ejecutan Python, leen Excel, ven el PDF y crean, calcan y
  consultan gráficos (si hay datos originales, los busca antes de calcar).
- **Celdas ancladas**: si insertas o borras filas o columnas en Excel,
  `\celda{E44}` sigue a su celda y Pyx corrige la referencia al compilar.
- **Vista previa al pasar el ratón** del valor de `\celda` (un rango, como
  tabla) y de `\py{…}`; en una fórmula, la fórmula con los valores.
- **Listas de opciones** al escribir argumentos: entornos de `\begin{`,
  carpetas y archivos de `\input{`, `\includegraphics{` o `\hoja{`, hojas
  del libro en `\hoja[`, etiquetas de `\ref{` con lo que etiquetan,
  paquetes, clases y colores.
- **Selección en columna** con el botón central (rueda) o Alt+Mayús, como en
  VS Code, y **alinear tablas** (Alt+Mayús+F o el botón de Tabla).
- **Atajos para todo** y **paleta de comandos** (Ctrl+Mayús+P); por ejemplo,
  mostrar u ocultar la barra lateral (Ctrl+Alt+B) o la cinta (Ctrl+F1).
- **Actualización automática**: una casilla para que Pyx se instale solo
  cuando todo está guardado y no estás escribiendo.

### Cambiado

- **Una celda vacía o con error no escribe nada en el PDF** (antes ∅ o el
  error en naranja): el aviso queda en el editor y en Problemas.
- **Carteles al pasar el ratón que no estorban**: no salen mientras escribes
  ni cuando el texto se mueve bajo el ratón quieto, se cierran con cualquier
  tecla y se abren al lado contrario de la línea en la que escribes. En
  Configuración → Editor: espera, «solo con Ctrl» o nunca.
- **Subrayados coherentes**: ya no se marcan claves, rutas, siglas, código ni
  valores de opciones; el clic derecho ofrece corregir, «No volver a marcar
  esto» y las acciones de cada aviso.

### Corregido

- La revisión gramatical no marca dobles espacios, comas dentro de `clave=valor`
  ni puntos de rutas.

## [2.5.0] — 2026-11-30

### Cambiado

- **`\celda` escribe lo que se ve en Excel**: los decimales, los miles, el `%`,
  las fechas y el texto del formato de cada celda (Más decimales en Excel → un
  decimal más en el PDF). Una celda «General», como la muestra Excel (diez
  cifras significativas como mucho). La coma o el punto decimal siguen el
  idioma del documento (babel / polyglossia). Las tablas usan columnas
  normales (`l`, `c`, `r`): no hacen falta columnas especiales.
- **Retirados los formatos propios de `\celda`** (`[.3f]`, `[coma]`, `[abs]`,
  plantillas, `cmd=`, `color=`, `[excel]`): el formato se decide en Excel; si un
  documento los lleva, se ignoran y se avisa. Quedan `[T]`, la hoja y el libro.
- La tipografía la decide el documento: `$\celda{E4}$` como fórmula,
  `\celda{E4}` como texto.
- Retirada la «vista previa rápida», que dibujaba las imágenes como recuadros
  al compilar en vivo y parecía que habían desaparecido.

### Añadido

- **Errores y celdas vacías en naranja** en el PDF (`#¡REF!`, `#¡DIV/0!`, ∅),
  sin detener nunca la compilación ni el índice.
- **La selección entra en el comando también desde el autocompletado**: con
  texto seleccionado, elegir `\textbf` de la lista lo deja dentro de las llaves
  (en `\textcolor{color}{texto}`, en «texto»).
- **Sugerencias de ortografía certeras**: la palabra correcta, primero (tildes,
  confusiones c/s/z, b/v, ll/y, h, y dos errores en una palabra).
- **Explorador**: arrastrar para mover funciona en Windows; «Nuevo archivo» y
  «Nueva carpeta» crean dentro de la carpeta seleccionada.

### Corregido

- Sin subrayado azul sobre `\cell`, `\celda` u otros comandos: la revisión
  gramatical ya no marca los espacios que dejaban al ocultarse.
- Si xdvipdfmx deja una imagen fuera del PDF, la pasada se repite con el
  controlador de XeLaTeX en vez de mostrar el PDF sin ella.
- Los decimales se redondean como Excel (1,005 → 1,01).

## [2.4.1] — 2026-11-29

### Añadido

- **`\celda` de otro libro u hoja, celda a celda**: `\celda[hoja=Datos]{E4}`,
  `\celda[libro=otro.xlsx]{B2}` o simplemente `\celda[sedimentos]{E4}`.
- **Alias en inglés**: `\sheet`, `\cell` y `\cellif` hacen lo mismo que
  `\hoja`, `\celda` y `\celdaif`.
- **`\celdaif{celda}{prueba}{sí}{no}`**: texto según el valor de una celda
  (`>0.35`, `<>0`, `="muy bien"`, `vacía`…).
- **Fórmulas de Excel sin valor guardado**: Pyx las calcula (SI anidados con
  texto, fórmulas arrastradas, SUMAR.SI, CONTAR.SI, PROMEDIO, REDONDEAR,
  BUSCAR por INDICE/COINCIDIR y muchas más).
- **Cierre automático siempre**: `(`, `[`, `{`, `\[`, `\(`; con texto
  seleccionado, un paréntesis o `$` lo envuelven, y al escribir un comando
  (`\textbf{`) el texto vuelve dentro al cerrar la llave `}`.
- **Una página a la vez de verdad**: la rueda y AvPág/RePág, flechas, Inicio y
  Fin pasan de página.
- **Actualizaciones de la misma versión**: una 2.4.1 publicada de nuevo con
  arreglos se ofrece como actualización («corregida»).

### Cambiado

- `\celda` escribe el número tal cual por defecto, sin alterar sus decimales
  según el formato de la celda; `\celda[excel]` lo muestra como Excel.
- `\py` y `\celda` siguen la tipografía de donde estén: matemática dentro de
  `$…$`, de texto fuera.
- Análisis más rápido con documentos enormes: miles de `\py` o de `\celda`
  en líneas largas o tablas largas, de segundos a milisegundos.

### Corregido

- Errores de Excel (`#¡REF!`, `#¡VALOR!`, `#N/A`…) se ven en el PDF y en el
  aviso, sin detener la compilación ni el índice.
- La fila de una tabla siguiente a otra con `\celda` de texto ya no desaparece
  (el texto va entre llaves para siunitx).
- Sin subrayado azul sobre `\celda`.
- Los botones de tabla funcionan en cualquier entorno con columnas (tablas
  propias, `tabularx`, `longtable`, columnas `P{…}`…).
- Las anotaciones no desaparecen al hacer zoom mientras se dibuja.
- La imagen generada por Python ya no desaparece durante la compilación.
- `\cell` de otros paquetes se respeta cuando no hay libro definido.

## [2.4.0] — 2026-11-29

### Añadido

- **Reglas sobre el PDF** (barra de anotación): regla recta, escuadra con
  transportador y transportador circular, como los de Xournal++, a escala real
  del papel en mm, cm, pulgadas, puntos o píxeles, con el ángulo en grados,
  radianes o gon. Se mueven arrastrándolas y giran con su asa o con la rueda
  (Mayús 15°, Alt 0,1°; imán a 15°). Con el lápiz, el rotulador, la línea o la
  flecha, un trazo que empieza junto a un borde lo sigue: rectas con cualquier
  inclinación y arcos en el transportador.
- **Visor: una página a la vez o dos páginas** (la primera a la izquierda, la
  siguiente a la derecha), además del continuo.
- **Notas \todo «en el margen»**: opción para que las notas se estrechen y
  quepan en la página sin ensancharla (Configuración → Visor PDF).
- **\celda con el formato de Excel**: sin formato propio, cada número respeta
  el de la celda sin dejar de ser un número (horas, fechas y decimales), así que
  sigue valiendo dentro de `\num`, `\SI` o pgfplots; con `\celda[excel]`, tal
  cual se ve en Excel (miles, porcentajes, monedas y texto del formato).
- **Vista previa rápida** (Configuración → Compilación): en la compilación en
  vivo, imágenes y PDF incluidos como recuadros, como «Fast [draft]» de Overleaf.
- **Tiempo de compilación en vivo** al pasar el ratón por el estado de la barra
  (1 min 1 s…), y el de la última al terminar.
- **Explorador estilo VS Code**: carpetas en línea fina y arrastrar archivos o
  carpetas a otra carpeta para moverlos.
- **Diccionario personal en `diccionario.txt`**, en la carpeta de configuración.
- **Las pestañas vuelven al reabrir Pyx** (restaurar la sesión, ahora por
  defecto), con la que estaba delante.
- **Skill para asistentes de IA** en la web, con todo lo necesario para trabajar
  con Pyx.
- **Manual**: capítulo «Referencia completa» con todos los ajustes, atajos y
  botones, y secciones nuevas (reglas, modos de página, panel «Por hacer»,
  símbolos, explorador).

### Cambiado

- **XeLaTeX escribe el PDF una sola vez** (desde la carpeta del proyecto, para que encuentre las
  imágenes con ruta relativa; si aun así no sale el PDF, la última pasada se
  repite como siempre): todas las pasadas sin PDF y
  `xdvipdfmx` al final. Cuando hace falta otra pasada, ya no se genera un PDF
  que se tira (en un informe de 14 páginas con 12 figuras, el motor pasa de
  1,27 s a 0,91 s); «Tiempos de Pyx» muestra el tiempo del PDF aparte.

### Corregido

- **Notas \todo**: la portada (u otra página con el mismo número impreso) ya no
  se ensancha, y en el visor las páginas con notas se alinean con las demás
  también en documentos con muchas notas.
- Ctrl+clic en el PDF con el visor ampliado vuelve a mostrar el editor en ese
  punto.
- Un documento nuevo, o sin PDF propio, ya no muestra el último PDF de otro
  documento; tampoco al cerrar todas las pestañas.
- Pegar con el botón derecho ya no hace que Edge pida permiso (Windows).
- La lupa en modo noche ya no tiene el fondo blanco.
- El globo de ortografía o gramática ya no aparece al seleccionar una palabra y
  es más pequeño.
- La configuración, las plantillas, el tema y los símbolos editados a mano no
  se pierden al actualizar: se sincronizan por fecha entre la carpeta de la
  instalación y la del usuario, al arrancar y antes de instalar.

## [2.3.1] — 2026-11-25

### Añadido

- **Panel «Por hacer»** (Índice): las notas `\todo` y `\missingfigure`, los
  comentarios `% TODO`, `% FIXME`, `% POR HACER` o `% NOTA` (también al final
  de una línea con un `\py{…}` o un `\celda{…}`, para anotar un valor) y los
  `# TODO` de las celdas de Python. Un clic lleva a la nota en el código y en
  el PDF.
- **Cambios** en el mismo panel, en un documento hecho con «Comparar
  versiones»: cada añadido y cada borrado, con un clic para ir a él.
- **Botón de correcciones** en el visor de un documento comparado: con los
  cambios marcados o solo la versión actual.
- **Símbolos desde un SVG** (Mis símbolos → SVG): el dibujo se convierte en un
  comando que se dibuja con TikZ, del tamaño y el color del texto, sin
  instalar nada.
- **Comandos de símbolo dibujados en el editor**: `\textordfeminine` se ve
  «ª», `\S` «§», `\textdegree` «°»…, y tus símbolos SVG como su dibujo. El
  comando vuelve al tocarlo con el cursor (Configuración → Editor).

### Corregido

- **Notas `\todo`:** el papel ya no cambia de tamaño, así que márgenes,
  cabecera y pie se quedan donde estaban. Solo se ensanchan, hacia la
  derecha y lo justo, las páginas con una nota al margen (no las de una
  `\missingfigure` ni las notas en línea). En el visor, esas páginas se
  alinean con las demás en lugar de centrarse solas. Las notas miden entre
  4 y 5 cm (antes, casi todo el margen ampliado). Con `babel` en español,
  la lista se llama «Por hacer».
- **Actualizar en Windows:** «Acceso denegado» al abrir el instalador. La
  descarga se guarda en `%LOCALAPPDATA%\Pyx\update`, no en la carpeta
  temporal, donde algunos antivirus no dejan ejecutar programas. Si el
  antivirus aún lo retiene, Pyx lo reintenta y lo abre por el shell de
  Windows. Si nada funciona, dice el código de error y dónde está el
  instalador, y ofrece la página de descargas.

## [2.3.0] — 2026-11-24

La 2.2.2 se retiró (le faltaba el instalador de Windows): sus correcciones
están aquí.

### Añadido

- **Comparar versiones** (Archivo → Revisar), como latexdiff y sin instalar
  nada: crea `<documento>-diff.tex` con lo añadido y lo borrado marcados, lo
  abre y lo compila. La versión anterior puede ser otro archivo (`.tex` o
  `.pltx`) o lo último guardado en el disco. Estilos **UNDERLINE** (añadido en
  azul subrayado, borrado en rojo tachado), **CFONT**, **CCHANGEBAR** (barra
  en el margen) y **BOLD**. Con «Varios archivos» expande `\input`,
  `\include` y `\subfile` antes de comparar (`--flatten`). Compara también
  dentro de títulos, pies de figura y notas (el índice y los marcadores
  muestran el título nuevo, limpio) y lista al final los cambios en las celdas
  de Python.
- **Notas `\todo` (todonotes) enteras.** Si el documento usa `todonotes`, la
  página se ensancha 6 cm a la derecha, una línea punteada marca dónde acaba la
  hoja original y las notas caben en el margen (también en páginas pares a
  doble cara). El botón de notas del visor las oculta (`todonotes` con
  `disable`) y la página vuelve a su tamaño; se imprimen tal como se ven.

### Corregido

- Hacer zoom con la rueda mientras se arrastra con el clic derecho ya no
  salta a las primeras páginas.

- **Documentos de pdfLaTeX sin PDF.** Pyx elige ahora el motor que el
  documento necesita: órdenes de pdfTeX (`\pdfgentounicode`,
  `\input glyphtounicode`…) → pdfLaTeX; `fontspec`, `unicode-math` o
  `polyglossia` → XeLaTeX; `\directlua` → LuaLaTeX. Manda antes el motor
  elegido para el documento o una línea `% !TeX program = …`. Un motor que no
  está instalado se sustituye por otro y se avisa.
- Las órdenes de pdfTeX ya no detienen XeLaTeX, LuaLaTeX ni Tectonic: en
  ellos no hacen nada.
- La barra de estado muestra el motor con el que compila el documento (antes,
  siempre el primero instalado) y cambia al cambiar el motor por defecto. «Motor
  de este documento» tiene la opción «El de por defecto».
- Los errores fatales del motor (`!pdfTeX error: … Font … not found` y
  similares) aparecen en Problemas y como motivo de «No hay PDF nuevo»; si no
  hay un error reconocible, se muestra lo último que dijo el motor.
- MiKTeX instala solo los paquetes que faltan al compilar, y si no encuentra
  una fuente instalada, Pyx actualiza sus mapas de fuentes y compila otra vez.

## [2.2.1] — 2026-11-23

### Añadido

- **El valor de cada `\celda` se ve en el editor**, junto al comando (como el
  de un `\py{}`), leído del libro sin compilar; si no se puede leer, dice por
  qué en el mismo sitio.
- **Ctrl+clic en `\celda{D18}`** abre el libro en Excel en esa hoja y celda (si
  ya está abierto, va a la celda); en `\hoja{…}`, abre el libro.
- El acceso directo del escritorio se llama **«Pyx 2.2.1»**: la versión, a
  simple vista.

### Corregido

- `\celda` en una **celda combinada** lee el valor de la combinación; las
  **fórmulas sin resultado guardado** (libros escritos por otros programas) se
  calculan (sumas, promedios, redondeos, operaciones…); se leen las celdas sin
  dirección en el XML. Una celda vacía avisa en Problemas.
- **Modo noche del PDF**: las letras negras salen blancas y limpias. El halo
  violeta eran los bordes de colores del suavizado de texto de Windows
  (ClearType); ahora el texto se dibuja sin él en modo noche.
- Los cuadros de diálogo (nombre de un entorno, avisos, preguntas) tienen el
  estilo de Pyx, no el del navegador o el del sistema.
- Autocompletado en inglés: la descripción de cada comando y entorno
  (`\section`…) y los textos de las plantillas (`title`, `caption`…).

## [2.2.0] — 2026-11-22

### Añadido

- **Datos de Excel y CSV sin Python.** `\hoja[Hoja]{libro.xlsx}` vincula un
  libro y su hoja; `\celda{E4}` coloca una celda y `\celda{E4:E8}` un rango,
  listo para un `tabular`; `\celda[T]{…}` lo transpone; `\celda{Hoja2!B2}`
  lee otra hoja. Pyx lee el archivo al compilar (los valores que guardó Excel,
  también los de las fórmulas) y CSV con «;» y coma decimal.
- **Abrir carpeta**: la carpeta del proyecto queda fija en el explorador,
  aunque no haya documentos abiertos, y se recuerda al reiniciar.
- La configuración se guarda sola en `config.json` en la carpeta `config` de
  la instalación (con copia en la carpeta del usuario), al cambiar cualquier
  ajuste y al cerrar, y se puede exportar e importar. En esa misma carpeta
  están `theme.css`, las plantillas, `macros.json` y `symbols.json`.
- La instalación trae el manual (en español y en inglés), los proyectos de
  ejemplo y la licencia. El manual tiene versión en inglés.
- Ejemplo nuevo, `05-datos-de-excel`, y todos los ejemplos en inglés.
- **Formato en `\celda`**, con la mini-lengua de formato de Python:
  `\celda[.3f]{E4}`, `\celda[,.2f]{…}`, `\celda[.1%]{…}`, `\celda[abs,.2f]{…}`,
  plantillas como `\celda[{:.2f}\,kN]{E4}`, coma decimal (`coma`),
  `cmd=\textbf`, `color=red` y `math`. Cualquier LaTeX alrededor funciona como
  con un texto (`\textbf{\celda{E4}}`, `$\celda{E4}$`); alrededor de un
  rango se aplica a cada celda. También lee los **nombres definidos** en
  Excel (`\celda{Caudal}`).
- **Insertar archivo** (el clip de Inicio → Insertar): Excel (pregunta la
  hoja), CSV, Jupyter, Python (ejecutar o mostrar el código), PDF (páginas o
  una página como figura), imagen, LaTeX y bibliografía. **Arrastrar** uno
  de esos archivos al editor escribe su llamada donde se suelta (con Mayús,
  abre el diálogo).
- **Biblioteca de plantillas** de tablas, figuras y llamadas a archivos: el
  código de los asistentes se puede editar a mano y guardar como plantilla,
  marcar una como predeterminada (también para lo que se arrastra) y
  borrarla. Son archivos `.tex` con marcadores `{{…}}`.
- **Tema personalizado**: un único `theme.css`, que empieza con todos los
  colores del tema claro u oscuro y admite cualquier regla CSS, como en VS Code.
- **Mis símbolos** en el panel de símbolos (`symbols.json`), con buscador.
- Explorador: **Copiar ruta** y **Copiar ruta relativa** (Mayús+Alt+C y
  Ctrl+Mayús+Alt+C).
- Las **pestañas** se reordenan arrastrándolas y se cierran con la rueda del
  ratón.

### Cambiado

- **Modo noche del PDF**: solo el papel y el texto negro cambian; los
  colores, las gráficas y las imágenes se conservan.
- **Ctrl+T sobre una selección** comenta solo lo seleccionado.
- Negrita, cursiva y demás formatos con el cursor en un `\py{}` se aplican
  al comando entero.
- Explorador, autocompletado y panel de problemas con el aspecto de VS Code.
- Un documento nuevo empieza vacío.
- Los temas son claro, oscuro y personalizado (el azul desaparece).
- Los desplegables abren una lista con el estilo de la app, no la del sistema.
- Panel de símbolos con la tipografía de las fórmulas (KaTeX), sin textos
  solapados.
- Panel lateral en este orden: Explorador, Estructura, Índice, Buscar.
- Toda la interfaz en inglés cuando se elige inglés (visor PDF, celdas,
  asistentes, avisos de compilación, menús y textos de ayuda).
- Los archivos de trabajo de LaTeX se borran al cerrar Pyx (y, si una sesión
  terminó mal, al arrancar): no se quedan en el ordenador.

### Corregido

- El instalador de Windows ya no lleva archivos comprimidos dentro (los
  proyectos de ejemplo van como carpetas) y Pyx ya no prueba a escribir junto
  a su ejecutable: son las dos cosas nuevas de la 2.2.0 que las heurísticas
  de algunos antivirus (Kaspersky) toman por un troyano, con el aviso «Windows
  no tiene acceso al dispositivo, ruta de acceso o archivo especificado».
  Cada publicación pasa ahora por Microsoft Defender y, si está configurado,
  por VirusTotal y la firma de SignPath antes de salir.
- Al hacer zoom en el editor (Ctrl+rueda) o cambiar la letra, los números de
  línea se quedaban desalineados y cortados hasta desplazarse.

## [2.1.0] — 2026-11-17

### Cambiado

- **Compartir queda en pausa.** La sesión compartida ya no aparece en la
  interfaz (ni el botón de la barra de título ni su pestaña del panel lateral)
  mientras se mejora. El código sigue en Pyx, sin activar; volverá en una
  versión posterior.
- El visor de PDF se mueve arrastrando con **el botón derecho, la rueda
  (botón central) o los dos**, a elegir en *Configuración → Atajos de teclado*
  (también en *Configuración → Visor PDF*). Por defecto, los dos, como antes.
- En `tabletex()` y `tex()`, `prec` son siempre **decimales**, también en una
  tabla de pandas o un array: `prec=1` escribe `41.2`, no `4e+01`.

### Corregido

- Al compilar, o tras un cambio grande, **el PDF ya no salta hacia la
  derecha**: si la página más ancha cambia, la vista se mantiene centrada donde
  estaba.
- Las **funciones de un cuaderno** vinculado con `\pynotebook{}` funcionan
  también en la compilación siguiente, al reutilizar los valores guardados
  (antes: «Can't get attribute … on `__main__`»). Los valores guardados por
  versiones anteriores se recalculan una vez.
- Un `\py{}` escrito dentro del código de una celda (en un comentario de
  Python, por ejemplo) ya no se evalúa como si fuera texto del documento.
- Un `\py{}` en un comentario de LaTeX (`% … \py{} …`) ya no produce el aviso
  «sin resolver».

### Para desarrollar

- `test/e2e/real-compile.test.js`: compila un proyecto completo con el
  compilador de Pyx, Python y LaTeX de verdad. Con él se construyen y se
  comprueban los [proyectos de ejemplo](https://lorgioo.github.io/Pyx-web/ejemplos/)
  de la web.

## [2.0.0] — 2026-11-17

Primera versión de la nueva etapa de Pyx. Recoge todo lo anterior y añade:

### Trabajar a la vez (sesión compartida)

- **Compartir** (arriba a la derecha): varias personas editan el mismo proyecto
  a la vez, como en Overleaf o Google Docs, sin pasarse archivos. Funciona sin
  configurar nada: Pyx trae puesto su servidor de sesiones.
- Se ve en tiempo real el **ratón** de cada persona (en el editor y en el PDF,
  en el mismo punto del texto o de la página aunque las ventanas sean
  distintas), su cursor y su selección; «Seguir a» alguien muestra lo que ve.
- El anfitrión elige por persona: **Python y LaTeX**, **solo LaTeX**, **solo
  Python** o **solo lectura**, y lo puede cambiar en directo. Su Pyx comprueba
  cada cambio contra el texto real y deshace lo que no está permitido, en
  cualquier archivo del proyecto (`.pltx`, `.tex`, `.sty`…).
- El anfitrión ejecuta el Python y compila para todos; el PDF llega a los
  invitados enviando solo las partes que cambian.
- Se comparte la **carpeta madre** del proyecto: capítulos, figuras y
  bibliografía en carpetas vecinas se abren, editan y compilan.
- Cifrado de extremo a extremo; ningún equipo abre puertos; el servidor no
  puede leer nada. Durante la sesión LaTeX se compila sin `shell-escape`, sin
  Lua y sin leer archivos de fuera del proyecto.
- Quien pierde la conexión sigue escribiendo y, al volver, todo se une solo,
  sin pedir paso otra vez. Probado con una docena de personas a la vez.
- Guía: `Manual de usuario/colaboracion.md`. El servidor (`server/`) se puede
  montar en cualquier sitio (`server/README.md`).

### Actualizaciones automáticas

- Pyx busca versiones nuevas al arrancar y cada dos horas; las descarga y
  comprueba (SHA-256) en segundo plano y las instala al cerrarse, o al momento
  con «Reiniciar para actualizar». En Windows, macOS y Linux (AppImage).
- Funciona aunque muchos equipos compartan la misma conexión (un aula, una
  oficina): no depende del límite de consultas de la API de GitHub.

### Compilar y ver

- «Compilar y ver» aprovecha el motor de LaTeX con el preámbulo ya cargado,
  y XeLaTeX escribe el PDF con compresión ligera: en un informe real de 18
  páginas, cada pasada baja de 17,3 s a 13,5 s.
- El visor dibuja en segundo plano el resto del documento mientras la vista
  está quieta: desplazarse es instantáneo.
- La página del PDF se mueve arrastrando con el botón derecho.
- Ctrl+clic exacto entre el código y el PDF, también debajo de tablas y
  figuras escritas con `\py{}` y en páginas sin texto.
- Marcadores del PDF fiables tras cada compilación, con número de página.
- Las figuras y tablas no pasan de su apartado (opcional, activado).

### Anotar el PDF

- Marcas editables con tiradores; flechas rectas, curvas o en codo, con una
  o dos puntas; trazo discontinuo; grosor a medida; puntero circular del
  tamaño de la punta; borrador entero o por partes; cuadros de texto; láser;
  comentarios plegables a su icono; exportar el PDF con las anotaciones.
- Mientras una herramienta está en la mano, las páginas no se mueven: ni
  solas ni al dibujar con un lápiz digital o con el dedo.

### Escribir

- Pegar una imagen la guarda en la carpeta del proyecto y escribe su figura.
- Asistentes de tabla y figura nuevos, con vista previa del código, pegar
  desde Excel en una rejilla y un estilo propio que se guarda.
- Corrector más completo en español: vocabulario técnico, verbos con
  pronombres, prefijos y adverbios; rojo para la ortografía, azul para la
  puntuación y los espacios, verde para la redacción.
- Ctrl+R reemplaza la palabra seleccionada en todo el documento.

### Aplicación

- El kernel de Python arranca siempre a la primera, aunque se abran dos a la
  vez.
- `\py{}` rechaza los datos ausentes de pandas (`pd.NA`, `pd.NaT`) como ya
  rechazaba NaN.
- La versión se ve en el título de la ventana.
- Configuración → General → «Buscar actualizaciones»: descarga, comprueba,
  instala y reabre Pyx sin más pasos.
- La carpeta del programa contiene solo el programa: compilaciones,
  registros y entornos de Python van a `%LOCALAPPDATA%\com.pyx.studio`. Lo
  que guardaban versiones anteriores se traslada solo al arrancar.
- Un `.pltx` guarda solo el documento y los resultados de sus celdas, no el
  PDF ni los archivos de compilación: pesa lo que el texto.
- La carpeta de trabajo no acumula basura: el visor no duplica el PDF, y al
  arrancar se borran los proyectos sin compilar desde hace un mes, las copias
  de la sesión anterior y los archivos intermedios.
- Pestañas de documentos más pequeñas, con ancho configurable.
- Instaladores comprobados con antivirus antes de publicarse.
