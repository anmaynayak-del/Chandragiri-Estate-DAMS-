'use client';

import React, { useEffect, useState } from 'react';

interface LoadingScreenProps {
  fullScreen?: boolean;
}

export default function LoadingScreen({ fullScreen = true }: LoadingScreenProps) {
  const [showIndicator, setShowIndicator] = useState(false);

  useEffect(() => {
    const timer = window.setTimeout(() => setShowIndicator(true), 250);
    return () => window.clearTimeout(timer);
  }, []);

  return (
    <div
      role="status"
      aria-live="polite"
      aria-label="Loading estate page"
      className={
        fullScreen
          ? 'fixed inset-0 z-[99999] flex items-center justify-center bg-[var(--bg-1)] select-none p-4'
          : 'flex items-center justify-center py-20 select-none p-4'
      }
      style={fullScreen ? {
        backgroundImage: 'linear-gradient(var(--notebook-line, transparent) 1px, transparent 1px)',
        backgroundSize: '100% 3rem',
      } : undefined}
    >
      {showIndicator && <div aria-hidden="true" className="h-7 w-7 rounded-full border-2 border-[var(--border)] border-t-[var(--primary)] motion-safe:animate-spin" />}
    </div>
  );
}
