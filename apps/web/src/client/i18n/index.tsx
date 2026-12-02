import React, { createContext, useContext, useMemo, useState } from 'react';
import en from './en.json';
import fr from './fr.json';

export type Locale = 'fr' | 'en';
type Dict = typeof fr;

const DICTS: Record<Locale, Dict> = { fr, en };
const STORAGE_KEY = 'skali_locale';

function detectInitialLocale(): Locale {
  const saved = localStorage.getItem(STORAGE_KEY);
  if (saved === 'fr' || saved === 'en') return saved;
  const nav = (navigator.language || 'fr').toLowerCase();
  return nav.startsWith('en') ? 'en' : 'fr';
}

interface I18nContextValue {
  locale: Locale;
  setLocale: (loc: Locale) => void;
  t: (path: string) => string;
}

const I18nContext = createContext<I18nContextValue | null>(null);

export function I18nProvider({ children }: { children: React.ReactNode }) {
  const [locale, setLocaleState] = useState<Locale>(detectInitialLocale);

  const setLocale = (next: Locale) => {
    setLocaleState(next);
    localStorage.setItem(STORAGE_KEY, next);
    document.documentElement.lang = next;
  };

  const value = useMemo<I18nContextValue>(() => {
    const dict = DICTS[locale];
    const t = (path: string): string => {
      const parts = path.split('.');
      let current: unknown = dict;
      for (const p of parts) {
        if (current && typeof current === 'object' && p in current) {
          current = (current as Record<string, unknown>)[p];
        } else {
          return path;
        }
      }
      return typeof current === 'string' ? current : path;
    };
    return { locale, setLocale, t };
  }, [locale]);

  return <I18nContext.Provider value={value}>{children}</I18nContext.Provider>;
}

export function useI18n(): I18nContextValue {
  const ctx = useContext(I18nContext);
  if (!ctx) throw new Error('useI18n must be used within I18nProvider');
  return ctx;
}
