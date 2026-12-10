# El kernel Python de Pyx

Un proceso Python persistente (`src-tauri/python/kernel.py`), lanzado por la app con el
intérprete elegido, que habla con ella por JSON. Se comporta como un kernel de Jupyter, con
algunas garantías extra pensadas para memorias de cálculo.

## Igual que Jupyter

- Espacio de nombres **vacío** al empezar y común a todas las celdas. Las celdas se ejecutan en
  `__main__` (`if __name__ == "__main__":` funciona; `pickle`, `joblib.dump`, `enum`,
  `typing.get_type_hints` con clases de celda funcionan).
- La última expresión de la celda se muestra (`x;` con punto y coma la silencia). `_`, `__`,
  `___`, `Out`, `In`, `_i` existen.
- Salidas ricas en el editor: DataFrames como tabla, matplotlib (figuras capturadas solas;
  `plt.show()` muestra cada figura en su sitio), sympy y cualquier `_repr_latex_` con KaTeX,
  plotly/bokeh/altair/vega dentro de la app (necesitan conexión: usan CDN), `display()`,
  `IPython.display` (`HTML`, `Math`, `Latex`, `Markdown`, `Image`, `display_id`/`update`,
  `clear_output`), colores ANSI y barras de progreso (`tqdm`).
- `get_ipython()` real cuando IPython está instalado; magias (`%time`, `%timeit`, `%pip`, `!cmd`,
  `%load_ext autoreload`, `%%writefile`…). `await` de nivel superior.
- Interrupción suave (botón de parar de la celda): `KeyboardInterrupt` en la celda; **las
  variables ya calculadas siguen en memoria**. Si no surte efecto (código C que no cede), una
  segunda pulsación ofrece la parada forzada (mata el proceso y se pierde la sesión).
- Reiniciar el kernel: Ctrl+Alt+R (proceso nuevo).

## Propio de Pyx

- **Directorio actual = carpeta del documento raíz**, y esa carpeta va primera en `sys.path`:
  `import helper` encuentra un `helper.py` junto al documento. Los módulos del proyecto se
  **recargan desde el código fuente** en cada compilación completa (editar `helper.py` siempre
  se nota; no deja `__pycache__` en tu carpeta). `os.chdir` en una celda persiste a la siguiente.
- **Cada compilación desde cero empieza limpia de verdad**: además de vaciar variables,
  restaura lo que las celdas cambian en el proceso: opciones de handcalcs, `rcParams` y backend
  de matplotlib, opciones de pandas/numpy (`set_printoptions`, `seterr`), sympy
  (`init_printing`, `evaluate`), `mpmath.mp.dps`, `decimal`, semillas aleatorias, filtros de
  `warnings`, `logging`, `locale`, `os.environ`, `sys.path`, `builtins`…
- **Si una celda modifica una librería** (`math.pi = 3.14`, `scipy.constants.g = 10`,
  `Fraction.__str__ = …`), eso no se puede deshacer dentro del proceso: en el siguiente reinicio
  la app arranca **un Python nuevo**. El registro lo indica: «Python : proceso nuevo: el
  documento modificaba math.pi».
- **Archivos leídos**: el kernel anota los archivos de datos que abre cada celda (`open`, pandas,
  openpyxl, numpy, PIL, pathlib, csv, json); si cambian, la compilación vuelve a ejecutar desde
  el principio. No ve lecturas hechas en C puro (h5py, netCDF4…): ahí, «Compilar» (desde cero).
- **Precalentamiento**: al abrir un documento, el kernel importa en segundo plano las librerías
  que usan sus celdas (solo las instaladas en Python, nunca módulos del proyecto), para que la
  primera compilación no espere a scipy o matplotlib.
- La salida a nivel de sistema (`os.system`, `subprocess`, printf de C, solvers como HiGHS) llega
  a la salida de la celda; nunca rompe la comunicación con la app.

## Qué no funciona (por diseño) y alternativa

| No funciona | Por qué | Alternativa |
|---|---|---|
| `input()`, `getpass()`, `msvcrt.getch()` | No hay consola | Asigna el valor en el código |
| `multiprocessing`/`ProcessPoolExecutor` con funciones definidas en una celda | Los procesos hijos no pueden importar `__main__` de Pyx (Jupyter en Windows se cuelga igual; Pyx da un error claro) | Mueve la función a un `.py` junto al documento e impórtala, o usa `joblib.Parallel` |
| `signal.signal(...)` | Las celdas corren en un hilo secundario | Evitarlo; usar temporizadores en hilos |
| Ventanas (Tk, Qt, `plt` interactivo) | Kernel sin pantalla (`MPLBACKEND=Agg`) | Salidas en línea; `%matplotlib inline` se acepta y no hace nada |
| `from __future__ import …` que afecte a celdas siguientes | Se aplica solo a su celda | Ponlo en cada celda que lo necesite |
| Un hilo que una celda dejó corriendo | Sobrevive al reinicio de compilación | Reiniciar el kernel (Ctrl+Alt+R) |

## Instalar librerías

- En una celda: `%pip install paquete` — usa **exactamente** el Python del kernel.
- En la terminal integrada (Ctrl+Alt+T): `python -m pip install paquete`, comprobando que
  `python` es el mismo intérprete que muestra la barra de estado de Pyx (si hay varios Python
  instalados, `pip` a secas puede instalar en otro).
- Tras instalar, reinicia el kernel (Ctrl+Alt+R) si la librería ya se había intentado importar.
