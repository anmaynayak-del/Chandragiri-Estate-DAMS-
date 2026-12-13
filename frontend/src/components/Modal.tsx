'use client';

import React, { useEffect, useId, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { X } from 'lucide-react';

interface ModalProps {
  isOpen: boolean;
  onClose: () => void;
  title: string;
  children: React.ReactNode;
  maxWidth?: string;
  fitVisualViewport?: boolean;
}

export default function Modal({ isOpen, onClose, title, children, maxWidth = 'max-w-lg', fitVisualViewport = false }: ModalProps) {
  const [mounted, setMounted] = useState(false);
  const overlayRef = useRef<HTMLDivElement>(null);
  const dialogRef = useRef<HTMLDivElement>(null);
  const onCloseRef = useRef(onClose);
  const titleId = useId();
  useEffect(() => { onCloseRef.current = onClose; }, [onClose]);

  useEffect(() => {
    setMounted(true);
  }, []);

  useEffect(() => {
    if (!isOpen || !mounted) return;
    const previousFocus = document.activeElement as HTMLElement | null;
    const previousOverflow = document.body.style.overflow;
    const focusable = () => Array.from(dialogRef.current?.querySelectorAll<HTMLElement>('button:not([disabled]), a[href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])') || []).filter((element) => element.getClientRects().length > 0);
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onCloseRef.current();
      if (e.key !== 'Tab') return;
      const elements = focusable();
      const first = elements[0], last = elements.at(-1);
      if (!first) { e.preventDefault(); dialogRef.current?.focus(); return; }
      if (!dialogRef.current?.contains(document.activeElement)) { e.preventDefault(); first.focus(); }
      else if (e.shiftKey && document.activeElement === first) { e.preventDefault(); last?.focus(); }
      else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first.focus(); }
    };
    document.body.style.overflow = 'hidden';
    window.addEventListener('keydown', handleKeyDown);
    const frame = requestAnimationFrame(() => (focusable()[0] || dialogRef.current)?.focus());
    return () => {
      cancelAnimationFrame(frame);
      document.body.style.overflow = previousOverflow;
      window.removeEventListener('keydown', handleKeyDown);
      if (previousFocus?.isConnected) previousFocus.focus();
    };
  }, [isOpen, mounted]);

  useEffect(() => {
    const viewport = window.visualViewport;
    const overlay = overlayRef.current;
    if (!fitVisualViewport || !isOpen || !mounted || !viewport || !overlay) return;
    const fit = () => {
      overlay.style.top = `${viewport.offsetTop}px`;
      overlay.style.height = `${viewport.height}px`;
    };
    fit();
    viewport.addEventListener('resize', fit);
    viewport.addEventListener('scroll', fit);
    return () => {
      viewport.removeEventListener('resize', fit);
      viewport.removeEventListener('scroll', fit);
      overlay.style.removeProperty('top');
      overlay.style.removeProperty('height');
    };
  }, [isOpen, mounted, fitVisualViewport]);

  if (!isOpen || !mounted) return null;

  const modalMarkup = (
    <div ref={overlayRef} className="fixed inset-0 z-50 flex items-center justify-center p-3 sm:p-4">
      {/* Backdrop */}
      <div
        className="fixed inset-0 bg-black/50 backdrop-blur-xs transition-opacity"
        onClick={onClose}
      />

      {/* Modal Dialog Content */}
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        tabIndex={-1}
        ref={dialogRef}
        style={fitVisualViewport ? { maxHeight: '100%' } : undefined}
        className={`relative flex max-h-[calc(100dvh-1.5rem)] w-full flex-col ${maxWidth} bg-[#FFFDF2] border border-[#D9D9B8] rounded-2xl sm:rounded-3xl shadow-2xl overflow-hidden z-10 animate-slide-up mx-auto`}
      >
        <div className="flex shrink-0 items-center justify-between gap-3 px-5 sm:px-7 py-4 sm:py-5 border-b border-[#D9D9B8]">
          <h3 id={titleId} className="min-w-0 break-words text-base sm:text-xl font-extrabold text-[#242817] tracking-tight">
            {title}
          </h3>
          <button
            onClick={onClose}
            className="w-11 h-11 rounded-full bg-[#EFEFD8] hover:bg-[#D9D9B8] text-[#242817] flex items-center justify-center transition-all cursor-pointer shadow-2xs shrink-0"
            aria-label="Close"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="min-h-0 overflow-y-auto overscroll-contain p-5 sm:p-7">
          {children}
        </div>
      </div>
    </div>
  );

  return createPortal(modalMarkup, document.body);
}
