# Trabajar en el código fuente de Pyx

Repositorio: GitHub `LorGIOO/Pyx` (licencia MIT, autor Lorgio).
Versión en `package.json`, `src-tauri/tauri.conf.json` y `src-tauri/Cargo.toml` (las tres a la
vez al publicar).

## Restricciones del usuario (siempre)

- **Él es el único autor**: nunca añadas `Co-Authored-By` ni firmas de IA en commits o PRs.
- No hagas `commit`, `push` ni publiques una versión sin que lo pida.
- Nunca toques sus proyectos reales: solo lectura si los menciona; las pruebas, sobre
  copias en el scratchpad.
- No instales nada en su Python: para herramientas usa un *venv* aislado en el scratchpad.
  No abras la ventana de la app desde las pruebas.
- Nada de `rm -rf` ni borrados fuera de carpetas temporales propias; verifica la ruta antes.
- Cambios visibles para el usuario → entrada en `CHANGELOG.md`, sección `## [Sin publicar]`
  (formato Keep a Changelog, en español, explicando el síntoma que se corrige).
- Interfaz y mensajes en **español**; comentarios del código en inglés, explicando el *porqué*
  (sigue la densidad de comentarios del archivo que tocas).

## Mapa del repositorio

```
js/main.jsx                 arranque del frontend, eventos entre ventanas (synctex:open…)
js/compile/compiler.js      orquesta la compilación (compileActive): celdas (ledger incremental),
                            \py/\pyif, copias .build.tex, motor. Partido en (2.8): roots.js (raíz
                            del documento), gather.js (árbol de \input), live-compile.js (compilar
                            al escribir), run-python.js (ejecutar las celdas), read-sheets.js
                            (\hoja/\celda), write-builds.js (las copias), show-pdf.js (mostrar el PDF), compile-control.js (cola,
                            cancelación, vigilante), compile-state.js (estado compartido: objeto C)
js/compile/latex-bridge.js  transformaciones puras: findPyExprs, resolvePyIf, resolvePyText,
                            neutralizeCells (quita celdas / pone handcalcs + mapa de líneas),
                            safetyPreamble (guardas), injectPreamble, findPyxLeaks; partes en
                            bridge-subst.js (sustitución con mapa de líneas) y build-hardening.js
js/compile/build-maps.js    mapas .build.tex ↔ fuente (pyx-mapas.json), ensureBuildMaps,
                            sourceOfBuild
js/compile/log-parser.js    errores del log de LaTeX → panel Problemas (archivo/línea reales)
js/compile/py-imports.js    imports de las celdas para el precalentamiento
js/core/platform.js         ÚNICA puerta a Tauri (invoke): compileLatex, kernelExec, fs…
js/core/paths.js            normalizePath, samePath, dirOf, joinPath (comparar rutas SIEMPRE así)
js/editor/cell-parse.js     parseo de celdas (%#python/%#end, ids, verbatim)
js/editor/cells.js          decoraciones de las celdas; cell-actions.js (ejecutar, editar, acciones
                            tipo VSCode), cell-head.js (barra e iconos), cell-output.js (salidas)
js/editor/cell-runner.js    envío al kernel, caché de renders de handcalcs, nsRecord; notebook-links.js
                            (\pynotebook: valores, instantáneas), kernel-complete.js (precalentar,
                            jedi), kernel-state.js (estado compartido: objeto K)
js/editor/user-dictionary.js  diccionario.txt: [palabras], [gramática es|en] (expresión => corrección
                            | explicación), [desactivadas]; las reglas de Pyx se escriben en él (BASE_RULES)
js/editor/ns-ledger.js      registro de lo que el kernel ya ejecutó (+ archivos leídos)
js/editor/py-ghost.js       vista previa en gris de \py{}
js/editor/commands.js       comandos del editor (forwardSearch = SyncTeX código → PDF)
js/pdf/preview.js           visor PDF.js (carga, zoom y ajuste); viewer-layout.js (geometría), viewer-render.js
                            (páginas en pantalla y su dibujo), viewer-synctex.js
                            (enlaces, Ctrl+clic → synctexJump), viewer-nav.js (marcadores, páginas),
                            viewer-events.js, viewer-search.js, viewer-loupe.js, viewer-state.js (V)
js/export/word.js           «Guardar como Word»: compila, lee el build y el PDF y escribe el .docx
                            (exportActiveToWord con onStep/signal/ai y las opciones includedPdfs,
                            pdfDpi, figureDpi, split)
js/export/word-ai.js        ayuda opcional de la IA (improveWithAi): equivalentes para las órdenes
                            desconocidas y correcciones de fórmulas/tablas/bibliografía, un mapa
                            «m|t|b\u0000original» → LaTeX; rehace la conversión con redo(), la
                            compara con el PDF (review-check.js) y solo deja lo que mejora
js/solid/components/WordExportDialog.jsx  ventana de exportación: opciones, progreso, Cancelar, IA
js/export/docx/             el conversor LaTeX → .docx, sin plantillas: reader/macros (expande macros
                            y .sty/.cls locales), measure/pdf-probe/styles (estilos medidos del PDF),
                            h-*.js (estructura, texto, listas, tablas, tblr, mates→OMML, refs,
                            flotantes, beamer, h-logic: condicionales, contadores y bucles),
                            settle.js (cada bloque a la altura que tiene en el PDF), bands.js
                            (encabezados, pies y secciones),
                            synctex.js (recortes del PDF), figurePages en index.js (TikZ compilado
                            aparte con preview; sameText comprueba que es la misma figura del PDF),
                            ooxml.js/zip.js (el .docx, con la fuente matemática incrustada)
js/solid/                   interfaz SolidJS: components/ (cinta, pestañas, paneles), stores/
src-tauri/src/lib.rs        comandos Tauri registrados (generate_handler!); los comandos viven en
                            cmd_files, cmd_python, cmd_paths, cmd_system y cmd_ai (2.8)
src-tauri/src/latex/        ejecución del motor (mod.rs): process, toolchain, engine, aux_tools,
                            chktex, tectonic, copies, pdf, diagnose; vigilante, Job Object,
                            cancelación, -recorder, -no-pdf/-draftmode, limpieza, SyncTeX
src-tauri/src/sheets/, ai/, update/   también partidos en submódulos (xlsx, formulas, csv…)
src-tauri/src/kernel.rs     proceso Python (los capítulos de python/kernel van INCRUSTADOS)
src-tauri/src/pltx.rs       leer/escribir el contenedor .pltx (zip)
src-tauri/src/workspace.rs  árbol de archivos
src-tauri/python/kernel/    el kernel en capítulos numerados que se unen en un solo script (kernel.rs;
                            test/kernel-file.js en las pruebas): protocolo JSON por descriptores
                            privados (01), módulo pyx (02), _fmt de \py (05), cuadernos (07, 08), handcalcs, restauración de estado, read tracking)
js/mcp/tools.js             herramientas del servidor MCP (callTool(name, args, quién)); el servidor es
                            src-tauri/src/mcp.rs (HTTP + puente stdio que abre Pyx si está cerrado)
src-tauri/src/ai/           conector: escribe Pyx en la config de cada app de IA, la abre/cierra,
                            sondea servidores locales (/v1/models) y hace el streaming HTTP del chat
js/ai/                      catalog (apps), connector (servidor, conectar y abrir), transport (peticiones,
                            formato OpenAI y el nativo de Ollama, errores), chat (bucle de
                            herramientas; también lo usa Word), chat-store, marks-commands, diff (por líneas)
js/editor/ai-marks.js       cursor y marcas de la IA (StateField: se mapean con las ediciones del
                            usuario); setup.js: applyAiChanges/acceptAi/revertAi (fuera del historial)
js/solid/components/AiDialog.jsx, AiChat.jsx   la ventana «Conectar una IA» y el panel de chat
                            (contexto automático y guía de skill/ en el primer mensaje: chat-store.js)
js/editor/py-complete.js    autocompletado de Python sin kernel: imports y alias, variables con su tipo
                            inferido, llamada en curso (kwargs), miembros por tipo; rankJedi con kernel
js/editor/ac-rank.js        orden de las sugerencias: prior general + uso en el proyecto + elecciones
                            recordadas (localStorage pyx.ac.picks); rankLatex
src-tauri/resources/skill/  esta guía, empaquetada (comando app_paths; herramienta pyx_guide)
js/editor/hover-policy.js   cuándo y hacia dónde se abren los carteles del ratón (politeHover)
js/editor/lint-hover.js     el cartel único de errores (las fuentes de lint usan noLintBox)
js/solid/components/useDialogDrag.js   mover cualquier diálogo por su barra de título (uno solo
                            para todos: no copiar el código en cada diálogo)
js/editor/caret-widget.js   NameCaret: cursor ajeno con banderita (colaboradores y la IA)
js/core/project-root.js     projectRoot(): carpeta del proyecto (raíz del documento o la del explorador)
js/collab/hooks.js          puntos de enganche del editor con una sesión compartida: el editor NUNCA
                            importa Yjs (se carga solo al empezar una sesión, desde collab/app.js)
test/*.test.js              vitest (los de kernel-* lanzan kernel.py real; se saltan sin Python)
examples/*.tex              documentos de ejemplo (test_simbiosis.tex: patrones correctos)
```

Archivos grandes partidos (2.8): el estado de módulo que comparten las partes está en un
objeto (`C`, `K`, `V`) de su propio módulo; las partes se importan entre sí (ciclos ES
permitidos: nada se lee al cargar). El archivo original re-exporta lo que era público, así
que los `import` de fuera no cambian.

## Comandos

Antes de dar algo por terminado: `npx vitest run`, `npx vite build` (Vite 8),
`cargo clippy --lib --tests` en `src-tauri` sin avisos (también con
`--target x86_64-pc-windows-gnu`: hay código solo para Windows).

```bash
npm run build                                         # frontend (Vite), debe salir sin avisos
```
```bash
npm test                                              # vitest run (incluye kernel real)
```
```bash
cargo test --manifest-path src-tauri/Cargo.toml       # pruebas Rust (latex.rs…)
```
```bash
cargo check --manifest-path src-tauri/Cargo.toml
```
```bash
npm run tauri:build                                   # instalador; solo si lo pide
```

`node --check archivo.js` para una comprobación rápida de sintaxis. `npm run tauri:dev`
abre la app (no lo lances en pruebas automáticas).

## Cómo funciona por dentro (lo que hay que respetar)

- **Flujo de una compilación** (`compiler.js`): archivos → celdas en orden de documento →
  `evals` de todas las `\py{}` y `bool(cond)` de `\pyif` en una sola petición → por archivo:
  `neutralizeCells` → `resolvePyIf` → `resolvePyText` → guardas con `injectPreamble` →
  escribir `<nombre>.build.tex` en la carpeta de trabajo → motor (`compile_latex`).
- **Protocolo del kernel**: una línea JSON por petición/respuesta. Petición de celda
  `{id, code, cwd, reset}`; de valores `{id, cwd, evals:[…], pure}`; también `prewarm`, `lint`,
  `interrupt`, `shutdown`. La respuesta trae `ok, stdout, stderr, result, error, displays,
  images, render` y, si el documento parcheó una librería, `restart`. Toda petición recibe
  respuesta, pase lo que pase.
- El kernel vuelve a una carpeta neutra entre peticiones (para no bloquear la carpeta del
  proyecto en Windows); cada petición fija su `cwd`.
- Las figuras se cierran al terminar cada celda (semántica de matplotlib-inline); por eso
  `figure()`/`figtex()` deben llamarse dentro de la celda.
- **Un número incorrecto en el PDF es el peor fallo posible**: ante la duda, no imprimir y
  avisar (como hace `_fmt` con NaN/arrays, y la compilación al detenerse en la celda fallida).

## Probar un cambio sin la app

Patrón probado: un script Node en el scratchpad que importa las funciones reales del repo
(`js/editor/cell-parse.js`, `js/compile/latex-bridge.js`), lanza `python -u` con los capítulos del kernel unidos (test/kernel-file.js) y
`MPLBACKEND=Agg`, ejecuta las celdas y los `evals` por el protocolo, construye el `.build.tex`
como `compiler.js` y lo compila con `xelatex -output-directory=…` desde una copia del proyecto.
Para ver el PDF, PyMuPDF (`fitz`) → PNG y leer la imagen.

## Trampas del entorno (Windows)

- **Heredocs de bash estropean las barras invertidas** en algunos casos (`\b` de
  `\begin` acabó como retroceso). Para scripts con LaTeX o regex, escribe el archivo con la
  herramienta Write, no con `cat <<EOF`.
- PowerShell 5.1: no hay `&&`/`||` (usa `; if ($?) {…}`); no redirijas `2>&1` en ejecutables.
- Python con `-I` ignora `PYTHONIOENCODING`: imprime con `ascii()` o escribe a archivo
  (la consola es cp1252).
- Un comando que combina borrados y rutas de `E:` puede ser bloqueado por el filtro de
  seguridad: separa las operaciones.
- El scratchpad puede vaciarse entre sesiones: recrea lo que necesites.
- Pruebas Rust que usan el estado global del motor deben serializarse (mutex `engine_turn`).
- Al comprobar procesos con PowerShell, excluye el propio PowerShell del recuento.
- El kernel y el Rust van dentro del binario: el usuario necesita **reconstruir/reinstalar**
  la app para notar cambios en ellos; el frontend también se empaqueta en el instalador.

## Pendiente conocido (a fecha de esta skill)

- Botón «Detener compilación» en la interfaz: `cancelCompile()` (compiler.js) y
  `compile_cancel` (Rust) existen, falta conectarlos a un botón.
- SyncTeX: `preview.js` (`synctexJump`), `commands.js` (`forwardSearch`) y el evento
  `synctex:open` de `main.jsx` deben pasar por `ensureBuildMaps` + `sourceOfBuild` para no abrir
  nunca un `.build.tex` (hoy puede pasar antes de la primera compilación de la sesión); en Rust,
  `synctex_view` necesita un respaldo a la línea más cercana con contenido.
- `figure()`/`figtex()` del módulo `pyx` guardan una figura vacía si no hay ninguna abierta
  (p. ej. llamados desde `\py{}`): deberían dar un error claro en vez de una imagen en blanco.
