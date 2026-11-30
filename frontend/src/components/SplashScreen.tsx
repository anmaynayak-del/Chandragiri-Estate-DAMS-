'use client';

import React, { useEffect, useState } from 'react';
import Image from 'next/image';

export default function SplashScreen() {
  const [visible, setVisible] = useState(true);
  const [fading, setFading] = useState(false);

  useEffect(() => {
    // Show splash for 700ms then smooth fade-out
    const fadeTimer = setTimeout(() => setFading(true), 700);
    const removeTimer = setTimeout(() => setVisible(false), 1100);

    return () => {
      clearTimeout(fadeTimer);
      clearTimeout(removeTimer);
    };
  }, []);

  if (!visible) return null;

  return (
    <div
      id="splash-screen"
      suppressHydrationWarning
      className={`fixed inset-0 z-[99999] flex flex-col items-center justify-center bg-[#F8F5E8] select-none p-4 transition-opacity duration-400 ${
        fading ? 'opacity-0 pointer-events-none' : 'opacity-100'
      }`}
    >
      <div className="relative flex items-center justify-center" suppressHydrationWarning>
        <div className="w-28 h-28 sm:w-32 sm:h-32 bg-[#FFFDF2] border border-[#D9D9B8] rounded-2xl sm:rounded-[20px] shadow-md p-3 sm:p-3.5 flex items-center justify-center">
          <Image
            src="/logo-clean.png"
            alt="Chandragiri Estate"
            width={120}
            height={120}
            priority
            className="w-full h-full object-contain"
          />
        </div>
        <div
          className="absolute top-full left-1/2 mt-6 sm:mt-7 -translate-x-1/2 w-9 h-9 border-[3.5px] border-[#D9D9B8] border-t-[#596B2F] rounded-full animate-spin"
          suppressHydrationWarning
        />
      </div>
    </div>
  );
}
