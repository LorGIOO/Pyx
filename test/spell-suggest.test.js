import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import { suggestWords, distance } from '../js/editor/spell-suggest.js';

const Nspell = createRequire(import.meta.url)('nspell');
const sp = Nspell(fs.readFileSync('public/dict/es.aff', 'utf8'), fs.readFileSync('public/dict/es.dic', 'utf8'));
const first = (w) => suggestWords(w, (x) => sp.correct(x), sp.suggest(w))[0];

describe('spelling suggestions: the right word first', () => {
  it.each([
    ['tambien', 'también'], ['mustra', 'muestra'], ['erocion', 'erosión'],
    ['clasificacion', 'clasificación'], ['Clasificacion', 'Clasificación'],
    ['velociadd', 'velocidad'], ['sedimetos', 'sedimentos'], ['diametro', 'diámetro'],
    ['caracteristicas', 'características'],
  ])('%s → %s', (w, good) => { expect(first(w)).toBe(good); }, 20000);
  it('an accent costs less than a letter', () => {
    expect(distance('tambien', 'también')).toBeLessThan(distance('tambien', 'cambien'));
  });
});
