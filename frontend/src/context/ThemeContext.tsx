'use client';

import React, { createContext, useContext, useState, useEffect, useCallback } from 'react';

export type Theme = 'olive-cream' | 'light' | 'dark';
export const VALID_THEMES: Theme[] = ['olive-cream', 'light', 'dark'];

interface ThemeContextType {
  theme: Theme;
  setTheme: (theme: Theme) => void;
  toggleTheme: () => void;
}

const ThemeContext = createContext<ThemeContextType>({
  theme: 'olive-cream',
  setTheme: () => {},
  toggleTheme: () => {},
});

export function ThemeProvider({ children }: { children: React.ReactNode }) {
  const [theme, setThemeState] = useState<Theme>('olive-cream');

  const applyThemeToDOM = useCallback((t: Theme) => {
    if (typeof document !== 'undefined') {
      document.documentElement.setAttribute('data-theme', t);
      if (document.body) {
        document.body.setAttribute('data-theme', t);
      }
    }
  }, []);

  useEffect(() => {
    try {
      const saved = (localStorage.getItem('chandragiri_theme') ||
        sessionStorage.getItem('appTheme')) as Theme;
      if (saved && VALID_THEMES.includes(saved)) {
        setThemeState(saved);
        applyThemeToDOM(saved);
        return;
      }
    } catch {
      // Storage access blocked or unavailable
    }
    applyThemeToDOM('olive-cream');
  }, [applyThemeToDOM]);

  const setTheme = (newTheme: Theme) => {
    if (!VALID_THEMES.includes(newTheme)) return;
    setThemeState(newTheme);
    try {
      localStorage.setItem('chandragiri_theme', newTheme);
      sessionStorage.setItem('appTheme', newTheme);
    } catch {
      // Storage error fallback
    }
    applyThemeToDOM(newTheme);
  };

  const toggleTheme = () => {
    setTheme(theme === 'dark' ? 'olive-cream' : 'dark');
  };

  return (
    <ThemeContext.Provider value={{ theme, setTheme, toggleTheme }}>
      {children}
    </ThemeContext.Provider>
  );
}

export function useTheme() {
  return useContext(ThemeContext);
}
