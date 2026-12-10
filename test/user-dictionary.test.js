import { describe, it, expect } from 'vitest';
import { parseDictionary, serializeDictionary, mergeBaseRules, compileRules, compileRule, badRules, BASE_RULES, BASE_VERSION } from '../js/editor/user-dictionary.js';
import { grammarHits } from '../js/editor/grammar.js';

const hits = (s, lang, rules) => grammarHits(s, lang, rules).map((h) => [s.slice(h.from, h.to), h.fix ?? null]);

describe('the single dictionary file', () => {
  it('reads the old format (one word per line) as words', () => {
    const d = parseDictionary('# comentario\nflector\nhormigón\n');
    expect(d.words).toEqual(['flector', 'hormigón']);
    expect(d.hadRules).toBe(false);
  });
  it('the first time, writes all of Pyx\'s rules into the file and keeps the words', () => {
    const d = parseDictionary('flector\n');
    expect(mergeBaseRules(d)).toBe(true);
    const text = serializeDictionary(d);
    const again = parseDictionary(text);
    expect(again.words).toEqual(['flector']);
    expect(again.es.length).toBe(BASE_RULES.es.length);
    expect(again.en.length).toBe(BASE_RULES.en.length);
    expect(again.base).toBe(BASE_VERSION);
    expect(mergeBaseRules(again)).toBe(false); // nothing more to add
  });
  it('a rule the user deleted stays deleted; a newer base only appends its own', () => {
    const d = parseDictionary(['# reglas-base: 1', '[gramática es]', 'osea => o sea | Se escribe «o sea»', '[gramática en]'].join('\n'));
    mergeBaseRules(d);
    expect(d.es.some((l) => l.startsWith('en base a'))).toBe(false); // base 1, deleted by the user
    expect(d.es.some((l) => l.startsWith('haber si'))).toBe(true); // new in base 2
    expect(d.en.some((l) => l.startsWith('alot'))).toBe(true);
  });
  it('switched-off warnings live in the same file', () => {
    const d = parseDictionary('[desactivadas]\nPalabra repetida\n');
    expect(d.off).toEqual(['Palabra repetida']);
    expect(parseDictionary(serializeDictionary({ ...d, base: 2 })).off).toEqual(['Palabra repetida']);
  });
});

describe('rules written by the user', () => {
  it('expression => fix | why, with alternatives', () => {
    const r = compileRule('a|b de => c | Por qué');
    expect(r).toMatchObject({ fix: 'c', message: 'Por qué', rule: 'a|b de' });
    const rules = compileRules(['hormigon => hormigón | Lleva tilde']);
    expect(hits('El hormigon y el Hormigon.', 'es', rules)).toEqual([['hormigon', 'hormigón'], ['Hormigon', 'hormigón']]);
  });
  it('a broken expression is skipped, not fatal', () => {
    expect(badRules(['(abierto => x', 'bien => b'])).toEqual(['(abierto => x']);
  });
  it('whole words only', () => {
    expect(hits('Un ejemplo osea uno.', 'es')).toEqual([['osea', 'o sea']]);
    expect(hits('Una oseata.', 'es')).toEqual([]);
  });
});

describe('built-in offline rules', () => {
  it('Spanish: dequeísmo, «a ver si», «hecho»', () => {
    expect(hits('Pienso de que sí.', 'es')[0][0]).toBe('Pienso de que');
    expect(hits('Haber si llega.', 'es')[0]).toEqual(['Haber si', 'a ver si']);
    expect(hits('Lo he echo yo.', 'es')[0][0]).toBe('he echo');
  });
  it('English: than/then, could of, a/an', () => {
    expect(hits('It is better then that.', 'en')[0][0]).toBe('better then');
    expect(hits('We could of won.', 'en')[0][0]).toBe('could of');
    expect(hits('This is a apple and an car.', 'en')).toEqual([['a', 'an'], ['an', 'a']]);
    expect(hits('A university, an hour, a one, an MRI.', 'en')).toEqual([]);
  });
});
