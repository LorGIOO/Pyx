import { describe, it, expect } from 'vitest';
import { alignTableBody } from '../js/editor/latex-table.js';

describe('align the columns of a table in the code', () => {
  it('lines up the & of single-line rows and leaves rules alone', () => {
    const body = '\n\\toprule\n  A & Bbbb & C \\\\\n\\midrule\n  $M_z$ & \\cell{D64:J64} \\\\\n  Clasificación (Folk) & muy bien& x\\\\[2pt]\n\\bottomrule\n';
    expect(alignTableBody(body)).toBe('\n\\toprule\n  A                    & Bbbb     & C \\\\\n\\midrule\n  $M_z$                & \\cell{D64:J64} \\\\\n  Clasificación (Folk) & muy bien & x \\\\[2pt]\n\\bottomrule\n');
  });
  it('braces and escaped & do not split cells', () => {
    expect(alignTableBody('a & \\textbf{x & y} \\& z & c \\\\\nlong cell & b & c \\\\\n'))
      .toBe('a         & \\textbf{x & y} \\& z & c \\\\\nlong cell & b                   & c \\\\\n');
  });
});
