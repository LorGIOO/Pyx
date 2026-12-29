# Handcalcs and units

A single file showing the most striking side of Pyx for a technical calculation:

- **handcalcs**: `%%render` cells put in the PDF the development of each formula with the values
  substituted and the result; `%%render params` writes only the data, in columns. `handcalcs.render`
  must be imported in an earlier cell.
- **pint**: every quantity with its units (`850 * u.kN`); conversions with `.to(u.kPa)`;
  `\py{sigma_max}` writes the number with its unit.
- `\pyif` compares quantities in different units without errors.
- A plot (buckling curve) with the column's point.

Open `calculation-with-units.pltx` and press **Compile & view**. It uses the libraries
`handcalcs`, `pint`, `numpy` and `matplotlib`: if your Python lacks any, click the **⚠ Missing**
notice in the status bar and Pyx installs them.

It works with handcalcs 2 and with version 1: the results are the same, and only the look of the
formulas and the decimals change a little.
