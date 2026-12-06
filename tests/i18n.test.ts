import { describe, expect, it } from 'vitest';
import { LANGUAGES, setLanguage, t } from '../src/i18n';
import de from '../src/locales/de';
import es from '../src/locales/es';
import fr from '../src/locales/fr';
import ja from '../src/locales/ja';
import pt from '../src/locales/pt';
import zh from '../src/locales/zh';

describe('Interface languages', () => {
  it('every language has every string', () => {
    const keys = Object.keys(es).sort();
    for (const d of [fr, de, pt, ja, zh]) expect(Object.keys(d).sort()).toEqual(keys);
    for (const d of [es, fr, de, pt, ja, zh]) for (const v of Object.values(d)) expect(v.trim()).not.toBe('');
    expect(LANGUAGES).toHaveLength(7);
  });
  it('translates, keeps "…" and bracketed detail, and falls back to English', () => {
    setLanguage('de');
    expect(t('Save')).toBe('Speichern');
    expect(t('Save As…')).toBe('Speichern unter…');
    expect(t('Current frame (12)')).toBe('Aktuelles Bild (12)');
    expect(t('Bounce in & out')).toBe('Abprallen (Anfang und Ende)');
    expect(t('My layer name')).toBe('My layer name');
    setLanguage('zh');
    expect(t('Sine in')).toBe('正弦缓入');
    setLanguage('en');
    expect(t('Save')).toBe('Save');
  });
});
