'use client';

import { useEffect } from 'react';
import Image from 'next/image';
import Link from './PageLink';
import { usePathname } from 'next/navigation';
import { X } from 'lucide-react';
import { useAuth } from '../context/AuthContext';
import { canViewPayments } from '../lib/access';

const links = [
  { href: '/dashboard', label: 'Dashboard' },
  { href: '/farms', label: 'Farms' },
  { href: '/workers', label: 'Workers' },
  { href: '/attendance', label: 'Attendance' },
  { href: '/ask-ai', label: 'Ask AI' },
  { href: '/payments', label: 'Payments' },
  { href: '/profile', label: 'My Profile' },
];

export default function Sidebar({ open, onClose }: { open: boolean; onClose: () => void }) {
  const pathname = usePathname();
  const { logout, isAdmin, user } = useAuth();

  useEffect(() => {
    if (!open) return;
    document.body.classList.add('mobile-nav-open');
    const closeOnEscape = (event: KeyboardEvent) => { if (event.key === 'Escape') onClose(); };
    window.addEventListener('keydown', closeOnEscape);
    return () => { document.body.classList.remove('mobile-nav-open'); window.removeEventListener('keydown', closeOnEscape); };
  }, [open, onClose]);

  if (!open) return null;

  return (
    <div className="fixed inset-0 z-50 flex">
      <button type="button" className="absolute inset-0 bg-black/30 backdrop-blur-sm" onClick={onClose} aria-label="Close Navigation" />
      <aside className="relative w-[280px] max-w-[85vw] h-full bg-[#FFFDF2] border-r border-[#D9D9B8] shadow-2xl flex flex-col z-10 animate-slide-up select-none overflow-y-auto overscroll-contain">
        <button type="button" onClick={onClose} className="absolute top-6 left-6 z-20 w-11 h-11 rounded-lg bg-[#FFFDF2] border border-[#D9D9B8] text-[#242817] hover:bg-[#EFEFD8] flex items-center justify-center transition-all shadow-xs cursor-pointer" aria-label="Close Navigation" title="Close Navigation"><X className="w-5 h-5 text-[#242817]" /></button>
        <div className="pt-[85px] px-6 pb-6 flex flex-col items-center text-center">
          <div className="w-[150px] h-[150px] rounded-xl overflow-hidden border-4 border-[#465624] bg-[#FFFDF2] shadow-sm mb-4 mx-auto flex items-center justify-center"><Image src="/logo-clean.png" alt="Chandragiri Estate" width={150} height={150} className="w-full h-full object-contain" /></div>
          <h2 className="text-[1.75rem] font-extrabold text-[#465624] tracking-tight leading-tight text-center">Chandragiri<br />Estate</h2>
        </div>
        <nav className="flex-1 px-4 space-y-1">
          {[...links.filter((link) => link.href !== '/payments' || canViewPayments(user)), ...(isAdmin ? [{ href: '/admin', label: 'Admin Panel' }] : [])].map(({ href, label }) => {
            const active = pathname === href || pathname === `${href}/`;
            return <Link key={href} href={href} onClick={onClose} className={`block w-full text-left px-5 py-3.5 rounded-lg text-base sm:text-[1.05rem] transition-colors select-none ${active ? 'bg-[#596B2F] text-white font-bold shadow-xs' : 'text-[#6B7057] font-semibold hover:bg-[#EFEFD8] hover:text-[#242817]'}`}>{label}</Link>;
          })}
        </nav>
        <div className="px-4 pt-2 pb-6 mt-auto"><button type="button" onClick={() => void logout()} className="w-full text-left px-5 py-3.5 rounded-lg font-extrabold text-base sm:text-[1.05rem] text-[#DC2626] hover:bg-rose-500/10 transition-colors cursor-pointer">Logout</button></div>
      </aside>
    </div>
  );
}
