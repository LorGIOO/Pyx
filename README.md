<div align="center">

<img src="src-tauri/icons/icon.png" alt="Pyx" width="104" height="104">

# Pyx

**El cálculo y el documento, en un mismo archivo.**

Un editor de LaTeX con celdas de Python dentro. Escribes el informe, calculas en él<br>
y el PDF sale con los números ya puestos. Cambias un dato y todo se actualiza.

[![Descargar para Windows](https://img.shields.io/badge/Descargar_para_Windows-3.0.0-007ACC?style=for-the-badge&logo=windows&logoColor=white)](https://github.com/LorGIOO/Pyx/releases/latest)
&nbsp;
[![Manual de usuario](https://img.shields.io/badge/Manual_de_usuario-PDF-1F2937?style=for-the-badge)](Manual%20de%20usuario/Manual%20de%20usuario%20de%20Pyx.pdf)
&nbsp;
[![User manual](https://img.shields.io/badge/User_manual-PDF-1F2937?style=for-the-badge)](Manual%20de%20usuario/Pyx%20user%20manual.pdf)
&nbsp;
[![Web de Pyx](https://img.shields.io/badge/Web-lorgioo.github.io%2FPyx--web-F4F2EC?style=for-the-badge&labelColor=16171B)](https://lorgioo.github.io/Pyx-web/)

**[lorgioo.github.io/Pyx-web](https://lorgioo.github.io/Pyx-web/)**: la presentación de Pyx, con demostraciones interactivas, [proyectos de ejemplo para descargar](https://lorgioo.github.io/Pyx-web/ejemplos/), las novedades de cada versión y el [manual en línea](https://lorgioo.github.io/Pyx-web/manual/).

<br>

<img src="Manual de usuario/capturas/interfaz.png" alt="Pyx: el código con sus celdas a la izquierda y el PDF a la derecha" width="92%">

</div>

<br>

## Cómo funciona

Un documento de Pyx es LaTeX normal con bloques de Python. Los bloques calculan; el texto usa sus resultados.

```latex
%#python
P, L = 15.0, 3.0                       # carga (kN) y vuelo (m)
flecha = P*1e3*(L*1e3)**3 / (3*210e3*8356e4)
%#end

La flecha en el extremo es de \py{round(flecha, 2)} mm,
\pyif{flecha <= L*1e3/300}{dentro}{fuera} del límite L/300.
```

Al compilar, Pyx ejecuta solo las celdas que han cambiado, pone cada valor en su sitio y genera el PDF. El documento sigue siendo LaTeX válido: las celdas son comentarios.

<br>

## Qué puedes hacer

<table>
<tr><td width="33%" valign="top">

**Escribir**

Editor de LaTeX con autocompletado de más de 300 comandos, errores marcados antes de compilar, corrector de español e inglés sin conexión (rojo ortografía, azul puntuación, verde redacción, con tus reglas en `diccionario.txt`), buscar y reemplazar en todo el proyecto y proyectos de varios archivos.

</td><td width="33%" valign="top">

**Calcular**

Celdas de Python como en Jupyter, con su salida debajo: tablas de pandas, gráficas, fórmulas. Autocompletado (con jedi, si lo tienes instalado). Solo se repite lo que depende de un cambio. Tus cuadernos `.ipynb` y scripts `.py` se vinculan con `\pynotebook{}` y `\pyfile{}`.

</td><td width="33%" valign="top">

**Llevar al PDF**

`\py{}` escribe un valor, `\pyif{}` elige un texto. `tabletex()` y `figtex()` convierten una tabla o una gráfica en LaTeX. Las celdas `%%render` de handcalcs muestran el desarrollo del cálculo. `\hoja{}` y `\celda{}` (o `\sheet{}` y `\cell{}`) colocan celdas de Excel o CSV, sin Python y tal como se ven en Excel: sus decimales, miles, fechas y unidades. Si insertas o borras filas o columnas en Excel, o cortas y pegas la celda en otro sitio, Pyx la encuentra y reescribe la referencia en tu código en cuanto guardas el libro. Una celda vacía o con error no escribe nada y el editor te avisa.

</td></tr>
<tr><td valign="top">

**Tablas e imágenes**

Pega celdas de Excel y salen como tabla. Asistentes con el código editable y una biblioteca de plantillas propias. **Pulsa una celda en el PDF y edítala ahí mismo**: texto, filas, columnas, alineación y líneas; el código se cambia solo. Arrastra un Excel, un cuaderno, un PDF o una imagen al editor y se escribe su llamada. Pega una imagen y queda guardada en el proyecto con su figura escrita.

</td><td valign="top">

**Ver y revisar**

Visor de PDF integrado y rápido con documentos largos, Ctrl+clic exacto entre código y PDF en los dos sentidos, marcadores, búsqueda y modo noche que no altera las imágenes. Comentarios como los del Acrobat clásico, unidos al texto que seleccionas, con su lista; lápiz y rotulador que salen rectos con Mayús, y reglas que miden lo que trazas. Todo se exporta con el PDF.

</td><td valign="top">

**Escribir a la vez que la IA**

La IA edita el documento mientras tú escribes: ves su cursor con su nombre y lo que cambia, marcado. Cada cambio se acepta o se revierte, uno a uno o todos, y las marcas se ocultan con un clic.

</td></tr>
<tr><td valign="top">

**Con tu IA**

Elige Claude, ChatGPT (Codex), Cursor, Copilot… y pulsa un botón: Pyx se configura en esa app y la abre, sin tocar archivos. Con Ollama, LM Studio, Jan o cualquier servidor compatible con OpenAI, o con tu clave de Claude, OpenAI, Gemini, Mistral u OpenRouter, chateas dentro de Pyx. La IA lee y edita tus documentos, compila y ejecuta Python. Se oculta desde Configuración.

</td><td valign="top">

**Todo con el teclado**

Un atajo para cada herramienta, todos cambiables, paleta de comandos (Ctrl+Mayús+P), selección en columna con el botón central y alineado de tablas (Alt+Mayús+F).

</td><td valign="top">

**Sin preparar nada**

Si no tienes Python o LaTeX, Pyx los prepara en su carpeta con un clic, sin tocar el sistema. Tus carpetas guardan solo tus archivos: un `.pltx` pesa lo que tu texto. Se actualiza solo desde Configuración.

</td></tr>
<tr><td valign="top">

**Volver atrás en cualquier archivo**

Un historial con la línea del tiempo de todo el proyecto, también los `.sty`, preámbulos y `.bib`: qué cambió, cuándo, lo que había antes y lo que hay ahora. Vuelves a una versión anterior solo en ese archivo.

</td><td valign="top">

**Pestañas en su ventana**

Arrastra una pestaña fuera de Pyx y llévala a otro monitor: es el mismo documento y se compila igual. El PDF sigue a la vista aunque abras un `.sty` o un `.bib`.

</td><td valign="top">

**Un menú Archivo como el de Word**

Documentos recientes con buscador, datos del documento, comparación de versiones y exportar a PDF o Word. Al abrir Pyx sigues donde lo dejaste, o empiezas de cero si lo prefieres.

</td></tr>
<tr><td valign="top">

**Guardar como Word**

*Archivo → Exportar* convierte el documento a `.docx` sin plantillas: toma del PDF página, márgenes, fuentes, colores, numeración de páginas y páginas en blanco. Todos los estilos quedan en el panel de Estilos de Word con su letra y su tamaño, y el interlineado es el exacto de LaTeX. Conserva índices que se actualizan, referencias vivas, ecuaciones editables de Word (también en tablas), tablas centradas con líneas continuas, figuras TikZ a alta resolución y la bibliografía.

</td><td valign="top">

**La IA como revisora del Word**

Con la ayuda de IA, Pyx compara cada fórmula, tabla y entrada de la bibliografía del Word con tu PDF y solo le pasa a la IA lo que no coincide. Cada corrección se vuelve a comprobar y solo se queda si Word queda más igual al PDF.

</td><td valign="top">

**Una guía para tu IA**

Pyx incluye una skill para IAs (también [en la web](https://lorgioo.github.io/Pyx-web/)): reglas para escribir código Pyx que funcione a la primera, diagnóstico de problemas y una subskill para que la IA exporte el documento a Word por su cuenta, leyendo todo el proyecto y revisando el resultado contra el PDF.

</td></tr>
</table>

<br>

## Instalación

| Sistema | Archivo |
|---|---|
| **Windows** 10/11 (64 bits) | [`Pyx_3.0.0_x64-setup.exe`](https://github.com/LorGIOO/Pyx/releases/latest) — no pide permisos de administrador |
| **Linux** | [`.deb`, `.rpm` o `.AppImage`](https://github.com/LorGIOO/Pyx/releases/latest) |

Si ya tienes Python (Anaconda, python.org…) o LaTeX (MiKTeX, TeX Live), Pyx los usa. Si no, al arrancar ofrece prepararlos. Las versiones nuevas se instalan desde **Configuración → General → Buscar actualizaciones**.

El [manual de usuario](Manual%20de%20usuario/Manual%20de%20usuario%20de%20Pyx.pdf) explica cada función con capturas. Está escrito y compilado con Pyx.

<br>

## Con qué está hecho

| Pieza | Para qué |
|---|---|
| [Tauri 2](https://tauri.app) (Rust) | La aplicación de escritorio: ventanas, archivos y los procesos de LaTeX y Python |
| [SolidJS](https://www.solidjs.com) | La interfaz |
| [CodeMirror 6](https://codemirror.net) | El editor de código |
| [PDF.js](https://mozilla.github.io/pdf.js/) · [pdf-lib](https://pdf-lib.js.org) | Mostrar el PDF · guardarlo con las anotaciones |
| Kernel de Python propio | Ejecutar las celdas y conservar sus variables entre compilaciones |
| [jedi](https://github.com/davidhalter/jedi) | Autocompletado y ayuda de Python, si está instalado; si no, Pyx usa el suyo, más sencillo |
| [XeLaTeX / pdfLaTeX / LuaLaTeX](https://www.latex-project.org) · [Tectonic](https://tectonic-typesetting.github.io) | Componer el PDF |
| [uv](https://github.com/astral-sh/uv) | Preparar un Python propio cuando no hay ninguno |
| Diccionarios [Hunspell](https://hunspell.github.io) (RLA) | El corrector ortográfico |
| [KaTeX](https://katex.org) | La vista previa de fórmulas en el editor |
| [handcalcs](https://github.com/connorferster/handcalcs) | El desarrollo de los cálculos en el PDF, si la tienes instalada: Pyx no la trae |

Ideas tomadas de TeXstudio, Jupyter, marimo (ejecución reactiva), latexmk y tex-fast-recompile (el motor de LaTeX con el preámbulo precargado).

<br>

## Desarrollo

```bash
npm install
npm run tauri:dev     # la aplicación, con recarga en caliente
npm test              # pruebas
npm run tauri:build   # el instalador
```

Requiere Node.js 18+ y Rust. Los instaladores de Windows y Linux los genera GitHub Actions al publicar una etiqueta `v*`.

## Licencia

[MIT](LICENSE).
