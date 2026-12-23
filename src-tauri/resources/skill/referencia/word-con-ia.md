# Subskill: exportar a Word «a pelo» con una IA

Úsala cuando el usuario quiera que **la IA misma** convierta su documento Pyx/LaTeX a Word
(`.docx`), sin la exportación a Word de Pyx (*Archivo → Exportar*) o además de él: «pásame esto a Word», «hazme el Word
tú», «el exportador no lo deja bien, hazlo a mano», «quiero el Word idéntico al PDF».
El objetivo es siempre el mismo: **un Word que se vea igual que el PDF compilado y que se pueda
seguir editando** (títulos con estilos, ecuaciones editables, referencias vivas). El PDF es la
referencia; el código dice qué significa cada cosa.

## 0. Entiende qué quiere (antes de tocar nada)

Interpreta la petición y deduce lo que no diga, sin interrogar al usuario:

| Si dice… | Entiende… |
|---|---|
| «pásalo a Word», «hazme el Word» | el documento raíz entero, igual que el PDF |
| «solo el capítulo 3», «solo las tablas» | solo esa parte, con el mismo aspecto que en el PDF |
| «para que mi tutor lo corrija», «editable» | estilos reales, ecuaciones de Word, nada de texto en imágenes |
| «igual que el PDF», «idéntico» | prioridad al aspecto: página, márgenes, fuentes, saltos, numeración |
| «con mi plantilla de Word» | usa ese `.docx`/`.dotx` como base de estilos y mete el contenido |

Pregunta **una sola cosa** y solo si de verdad cambia el resultado (por ejemplo, qué archivo es
el principal cuando hay dos candidatos). Trabaja **siempre sobre una copia**: no modifiques los
archivos del proyecto del usuario.

## 1. Lee TODO el proyecto primero

No conviertas nada hasta haber leído el proyecto entero. Haz un inventario:

1. **Documento raíz**: el `.pltx`/`.tex` con `\documentclass`. Un `.pltx` es un zip con
   `source.tex` (el código), `outputs.json` y `manifest.json`:
   `python -c "import zipfile;print(zipfile.ZipFile('doc.pltx').read('source.tex').decode())"`.
2. **Árbol de archivos**: sigue cada `\input`, `\include`, `\subfile`, `\includepdf`,
   `\includegraphics`, `\pyfile`, `\pynotebook`, `\hoja`/`\celda` y `\bibliography`/`\addbibresource`.
3. **Estilos propios**: lee los `.sty`/`.cls` del proyecto (por ejemplo `memoria.sty`): macros,
   entornos, colores, cabeceras, `\titleformat`, `\captionsetup`, `\blankpage`, tablas a medida.
   Apunta qué produce cada macro, no la inventes.
4. **Lo compilado**: el **PDF** y, en la carpeta de trabajo, `.build.tex` (el documento con los
   `\py{}` ya resueltos: úsalo para los valores), `.aux` (números de secciones, figuras, tablas,
   ecuaciones y páginas), `.toc`/`.lof`/`.lot`, `.bbl` (bibliografía formateada) y `.synctex.gz`.
   Si no hay PDF actualizado, pide compilar (o compila con la herramienta `compile` del MCP).
5. **Mide el PDF**: tamaño de página y márgenes, fuentes y tamaños (`pdffonts`, pdfplumber o
   PyMuPDF), interlineado, sangrías, colores de títulos y tablas, cabecera y pie, en qué página
   empieza cada capítulo, qué páginas van en blanco, dónde empieza la numeración (`i`, `ii`… o
   sin número en portada e índice) y cómo se numeran las ecuaciones (`(1)`, `[1]`, `(2.3)`).

**Nunca recalcules**: los números salen del `.build.tex`/PDF, no de volver a ejecutar Python.

## 2. Elige el camino

1. **Primero, el exportador de Pyx** (*Archivo → Exportar → Word*, con «Ayuda de IA»): hace el 90 % y
   compara solo fórmulas, tablas y bibliografía con el PDF. Si el usuario quiere que lo hagas tú
   sin él, o lo que salió no basta, sigue con el 2.
2. **Conversión propia**: escribe un script (Python con `python-docx` + `lxml`, o docx.js) que
   genere el `.docx` desde el inventario. Para ecuaciones, LaTeX → MathML → OMML (`latex2mathml`
   + la hoja `MML2OMML.XSL` de Office, o el OMML de pandoc: `pandoc -f latex -t docx` sobre un
   fragmento). `pandoc` sirve de punto de partida para el texto, pero **no** da el aspecto: hay
   que reescribir estilos, tablas y numeración.

## 3. Reglas de la conversión

- **Estilos, no formato suelto**: Título 1/2/3 numerados como en el PDF, Normal con la fuente,
  tamaño, interlineado y sangría medidos, Descripción para rótulos, TDC 1…n para el índice.
  Define **todos** los estilos (Título 1–6 aunque no se usen, Strong, Emphasis…) con fuente y
  tamaño **explícitos** en cada uno, para que la persona los vea y cambie en el panel de Estilos.
- **Interlineado exacto** (`w:lineRule="exact"`) con el de LaTeX en el texto: con «al menos»
  Word abre la línea según la fuente (Latin Modern: 15,6 pt a 11 pt, LaTeX 13,6 pt). En párrafos
  con fórmulas o imágenes, «al menos» para que no se recorten. Comprueba tamaños e interlineado
  midiendo el PDF original y el Word renderizado.
- **Índices** como campos de Word (`TOC \o "1-3" \h`, `TOC \c "Tabla"`), que se actualizan con F9.
- **Referencias**: marcadores en cada etiqueta y campos `REF`/`PAGEREF`; rótulos con `SEQ` y el
  nombre que imprime el PDF («Tabla», «Cuadro», «Figura»). Nunca «??».
- **Ecuaciones**: OMML editable; la fuente **Cambria Math** (las fuentes de LaTeX incrustadas
  dejan las fórmulas en blanco en tablas y ecuaciones numeradas). Numeradas: tabla invisible de
  3 columnas o tabulaciones centrada/derecha, con los signos del PDF.
- **Fórmulas en celdas**: las sencillas (`$D_{50}$`, `$\rho_s$`, números) como texto con letra
  de fórmulas, cursiva y subíndices; las complejas, OMML.
- **Tablas**: mismas columnas, alineación, celdas combinadas (`\multicolumn`, `\multirow`),
  colores, bordes **continuos** (booktabs: gruesa arriba y abajo, fina bajo la cabecera, sin
  verticales), **centradas** si el PDF las centra, sin partirse (filas con «mantener con el
  siguiente») salvo las largas, que repiten la cabecera.
- **Figuras**: la imagen original del proyecto; TikZ/pgfplots, portadas y cajas a medida
  recortadas del PDF a 300-600 ppp, con su tamaño real.
- **Páginas**: secciones de Word para cada cambio de numeración o de orientación; páginas en
  blanco donde las haya en el PDF; cabecera y pie como en el PDF (sin ellos en las páginas
  con `\thispagestyle{empty}`).
- **Bibliografía**: el texto del `.bbl`/PDF, con la sangría francesa y el orden del PDF.

## 4. Revisa contra el PDF hasta que coincida

No entregues sin comparar. Convierte el `.docx` a PDF (Word, o
`soffice --headless --convert-to pdf`) y compara con el original:

1. **Texto y números**: extrae las palabras de los dos PDF y compara las bolsas de palabras;
   cualquier número que falte o sobre es un error. Mira también las celdas de tablas una a una.
2. **Recuento**: mismas secciones, ecuaciones (y su numeración), tablas, figuras, notas al pie,
   entradas de bibliografía y páginas (±1-2 por diferencias de fuente, nunca más).
3. **A ojo**: renderiza ambas a imagen (`pdftoppm -r 60`) y míralas página a página, lado a lado:
   fórmulas visibles, tablas centradas y con líneas continuas, valores en las celdas, rótulos
   pegados a su tabla o figura, páginas en blanco, numeración de páginas, títulos.
4. **Corrige y repite** hasta que no queden diferencias visibles. Si algo no se puede igualar
   en Word (un efecto de TikZ, una fuente que no existe), resuélvelo con una imagen del PDF y dilo.

## 5. Entrega

- La ruta del `.docx` (junto al PDF o donde pida el usuario).
- Una lista corta y honesta: qué se ha comprobado, qué difiere todavía y por qué.
- Nada de cambios en el proyecto del usuario, ni commits, salvo que lo pida.
