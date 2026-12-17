'use client';

import React, { useEffect, useRef, useState } from 'react';
import { Calendar } from 'lucide-react';
import { formatDateDDMMYYYY, isValidIsoDate, parseDDMMYYYYToIso } from '../lib/dates';

export type DateInputChangeEvent = { target: { value: string } };

type DateInputProps = {
  id?: string;
  value: string;
  onChange: (event: DateInputChangeEvent) => void;
  disabled?: boolean;
  required?: boolean;
  className?: string;
  wrapperClassName?: string;
  'aria-label'?: string;
  placeholder?: string;
};

function formatDigitsToDDMMYYYY(raw: string): string {
  const digits = raw.replace(/\D/g, '').slice(0, 8);
  if (digits.length <= 2) return digits;
  if (digits.length <= 4) return `${digits.slice(0, 2)}-${digits.slice(2)}`;
  return `${digits.slice(0, 2)}-${digits.slice(2, 4)}-${digits.slice(4)}`;
}

export default function DateInput({
  id,
  value,
  onChange,
  disabled,
  required,
  className = '',
  wrapperClassName = '',
  'aria-label': ariaLabel,
  placeholder = 'DD-MM-YYYY',
}: DateInputProps) {
  const [text, setText] = useState(() => (isValidIsoDate(value) ? formatDateDDMMYYYY(value) : ''));
  const textRef = useRef<HTMLInputElement>(null);
  const pickerRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    setText(isValidIsoDate(value) ? formatDateDDMMYYYY(value) : '');
    textRef.current?.setCustomValidity('');
  }, [value]);

  const handleTextChange = (event: React.ChangeEvent<HTMLInputElement>) => {
    const raw = event.target.value;
    if (isValidIsoDate(raw)) {
      setText(formatDateDDMMYYYY(raw));
      textRef.current?.setCustomValidity('');
      onChange({ target: { value: raw } });
      return;
    }

    const formatted = formatDigitsToDDMMYYYY(raw);
    setText(formatted);

    if (formatted === '') {
      textRef.current?.setCustomValidity('');
      onChange({ target: { value: '' } });
      return;
    }

    if (formatted.length === 10) {
      const iso = parseDDMMYYYYToIso(formatted);
      if (iso) {
        textRef.current?.setCustomValidity('');
        onChange({ target: { value: iso } });
      } else {
        textRef.current?.setCustomValidity('Enter a valid date in DD-MM-YYYY format');
      }
      return;
    }

    textRef.current?.setCustomValidity('Enter a valid date in DD-MM-YYYY format');
  };

  const openPicker = () => {
    const picker = pickerRef.current;
    if (!picker || disabled) return;
    if (typeof picker.showPicker === 'function') {
      try {
        picker.showPicker();
        return;
      } catch {
        // Fallback for browsers without showPicker support.
      }
    }
    picker.focus();
    picker.click();
  };

  return (
    <div className={`relative w-full ${wrapperClassName}`}>
      <input
        ref={textRef}
        id={id}
        type="text"
        inputMode="numeric"
        maxLength={10}
        placeholder={placeholder}
        aria-label={ariaLabel}
        required={required}
        disabled={disabled}
        value={text}
        onChange={handleTextChange}
        className={`${className} pr-10`}
      />
      <input
        ref={pickerRef}
        type="date"
        tabIndex={-1}
        aria-hidden="true"
        disabled={disabled}
        value={isValidIsoDate(value) ? value : ''}
        onChange={(event) => {
          const next = event.target.value;
          setText(isValidIsoDate(next) ? formatDateDDMMYYYY(next) : '');
          textRef.current?.setCustomValidity('');
          onChange({ target: { value: next } });
        }}
        className="pointer-events-none absolute right-0 top-0 h-full w-9 opacity-0"
      />
      <button
        type="button"
        tabIndex={-1}
        disabled={disabled}
        aria-label={ariaLabel ? `Pick ${ariaLabel}` : 'Pick date'}
        onClick={openPicker}
        className="absolute right-2.5 top-1/2 -translate-y-1/2 rounded p-1 text-[var(--text-muted)] hover:text-[var(--text-strong)] disabled:opacity-40"
      >
        <Calendar className="h-4 w-4" aria-hidden="true" />
      </button>
    </div>
  );
}
