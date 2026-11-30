'use client';

import React from 'react';
import { Menu, Sun, Moon, Globe } from 'lucide-react';
import { useTheme } from '../context/ThemeContext';
import { useI18n } from '../context/I18nContext';
import { Language } from '../i18n/translations';

interface TopBarProps {
  onOpenMobile: () => void;
  title?: string;
}

export default function TopBar({ onOpenMobile, title }: TopBarProps) {
  const { theme, toggleTheme } = useTheme();
  const { language, setLanguage, t } = useI18n();

  const handleLanguageChange = (e: React.ChangeEvent<HTMLSelectElement>) => {
    setLanguage(e.target.value as Language);
  };

  return (
    <header className="sticky top-0 z-30 flex items-center justify-between h-16 px-4 md:px-8 bg-[var(--surface)]/90 backdrop-blur-md border-b border-[var(--border)] transition-colors duration-200">
      <div className="flex items-center gap-3">
        <button
          onClick={onOpenMobile}
          className="lg:hidden p-2 rounded-xl text-[var(--text-strong)] hover:bg-[var(--surface-hover)] transition-colors"
          aria-label="Open mobile menu"
        >
          <Menu className="w-5 h-5" />
        </button>
        {title && (
          <h2 className="text-lg md:text-xl font-bold text-[var(--text-strong)] tracking-tight">
            {title}
          </h2>
        )}
      </div>

      <div className="flex items-center gap-2 md:gap-3">
        {/* Language Selector */}
        <div className="relative flex items-center">
          <Globe className="w-4 h-4 absolute left-2.5 text-[var(--text-muted)] pointer-events-none" />
          <select
            value={language}
            onChange={handleLanguageChange}
            className="pl-8 pr-7 py-1.5 text-xs md:text-sm font-semibold rounded-xl bg-[var(--surface-solid)] border border-[var(--border)] text-[var(--text-strong)] hover:border-[var(--primary)] focus:outline-none focus:ring-2 focus:ring-[var(--primary-light)] appearance-none cursor-pointer transition-all"
            aria-label={t('common.language')}
          >
            <option value="en">English (EN)</option>
            <option value="kn">ಕನ್ನಡ (KN)</option>
            <option value="hi">हिंदी (HI)</option>
          </select>
        </div>

        {/* Theme Switcher Button */}
        <button
          onClick={toggleTheme}
          className="p-2 rounded-xl text-[var(--text-body)] hover:text-[var(--text-strong)] bg-[var(--surface-solid)] border border-[var(--border)] hover:bg-[var(--surface-hover)] transition-all"
          title={theme !== 'dark' ? 'Switch to Dark' : 'Switch to Olive Cream'}
          aria-label="Toggle Theme"
        >
          {theme !== 'dark' ? (
            <Moon className="w-4 h-4 text-emerald-700" />
          ) : (
            <Sun className="w-4 h-4 text-amber-400" />
          )}
        </button>
      </div>
    </header>
  );
}
