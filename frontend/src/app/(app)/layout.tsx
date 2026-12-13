'use client';

import React, { useEffect, useState } from 'react';
import { usePathname } from 'next/navigation';
import { Menu } from 'lucide-react';
import Sidebar from '../../components/Sidebar';
import LoadingScreen from '../../components/LoadingScreen';
import CloudBanner from '../../components/CloudBanner';
import { useAuth } from '../../context/AuthContext';
import NotificationBell from '../../components/NotificationBell';

export default function AppLayout({ children }: { children: React.ReactNode }) {
  const [sidebarOpen, setSidebarOpen] = useState(false);
  const { user, loading } = useAuth();
  const pathname = usePathname();
  const isAskAi = pathname?.includes('ask-ai');
  useEffect(() => {
    const open = () => setSidebarOpen(true);
    window.addEventListener('chandragiri:open-navigation', open);
    return () => window.removeEventListener('chandragiri:open-navigation', open);
  }, []);

  if (loading) {
    return <LoadingScreen fullScreen={true} />;
  }

  if (!user) {
    return null;
  }

  return (
    <div className="min-h-screen w-full max-w-full overflow-x-hidden relative text-[#3E452B]" suppressHydrationWarning>
      {/* Slide-out Sidebar Drawer */}
      <Sidebar open={sidebarOpen} onClose={() => setSidebarOpen(false)} />
      <NotificationBell key={user.id} />

      {/* Fixed Hamburger Menu Button - Far left side (Compact on mobile) */}
      {!isAskAi && <button
        onClick={() => setSidebarOpen(true)}
        className={`${isAskAi ? 'fixed bottom-5 left-1.5 sm:left-2.5' : 'fixed top-4 left-4 sm:top-6 sm:left-6'} z-40 w-11 h-11 rounded-lg bg-[#FFFDF2] border border-[#D9D9B8] text-[#242817] hover:bg-[#EFEFD8] flex items-center justify-center transition-all shadow-xs cursor-pointer active:scale-95`}
        aria-label="Open Navigation Menu"
        title="Open Menu"
      >
        <Menu className="w-5 h-5" />
      </button>}

      {/* Main Content Area - Max width 1400px, responsive padding clearing hamburger */}
      <div className="w-full min-h-screen max-w-full overflow-x-hidden flex flex-col items-center justify-start" suppressHydrationWarning>
        <main
          className={isAskAi
            ? 'flex h-[100dvh] w-full min-w-0 flex-col'
            : 'max-w-[1400px] mx-auto w-full px-3.5 sm:px-8 lg:px-12 min-w-0 pt-16 sm:pt-20 pb-16'}
          suppressHydrationWarning
        >
          {children}
        </main>
      </div>

      {/* Cloud Status Notice (Matches screenshots) */}
      <CloudBanner />
    </div>
  );
}
