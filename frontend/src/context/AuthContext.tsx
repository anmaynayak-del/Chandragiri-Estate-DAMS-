'use client';

import React, { createContext, useContext, useState, useEffect, useCallback, useRef } from 'react';
import { usePathname } from 'next/navigation';
import { User } from '../types';
import { api, setToken, clearToken, getToken, USER_KEY, TOKEN_KEY } from '../lib/api';
import { replacePage } from '../lib/navigation';
import { refreshNotificationSubscription } from '../lib/notifications';
import { useToast } from './ToastContext';

interface AuthContextType {
  user: User | null;
  loading: boolean;
  isAuthenticated: boolean;
  isAdmin: boolean;
  login: (username: string, password: string) => Promise<void>;
  logout: () => Promise<void>;
  refreshProfile: () => Promise<void>;
}

const AuthContext = createContext<AuthContextType>({
  user: null,
  loading: true,
  isAuthenticated: false,
  isAdmin: false,
  login: async () => {},
  logout: async () => {},
  refreshProfile: async () => {},
});

export function AuthProvider({ children }: { children: React.ReactNode }) {
  const [user, setUser] = useState<User | null>(null);
  const [loading, setLoading] = useState<boolean>(true);
  const [verificationError, setVerificationError] = useState('');
  const verifying = useRef(false);
  const { showToast } = useToast();
  const pathname = usePathname();
  const userId = user?.id;
  const userRevision = user?.updated_at;

  const refreshProfile = useCallback(async () => {
    if (verifying.current) return;
    verifying.current = true;
    setVerificationError('');
    let token = '';
    try {
      localStorage.removeItem(USER_KEY);
      sessionStorage.removeItem(USER_KEY);
      token = getToken();
      if (!token) { setUser(null); return; }
      const res = await api.getProfile();
      if (getToken() !== token) return;
      if (res && res.user) {
        setUser(res.user);
      }
    } catch (error) {
      if (token && getToken() !== token) return;
      if (error instanceof Error && 'status' in error && (error.status === 401 || error.status === 403)) {
        clearToken();
        setUser(null);
        return;
      }
      setVerificationError(error instanceof Error ? error.message : 'Could not verify your sign-in. Please try again.');
    } finally {
      verifying.current = false;
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    let lastCheck = 0;
    const verifyOnReturn = () => {
      if (document.visibilityState !== 'visible' || Date.now() - lastCheck < 1500) return;
      lastCheck = Date.now();
      void refreshProfile();
    };
    const changedSession = (event: StorageEvent) => { if (event.key === TOKEN_KEY) void refreshProfile(); };
    window.addEventListener('focus', verifyOnReturn);
    document.addEventListener('visibilitychange', verifyOnReturn);
    window.addEventListener('storage', changedSession);
    return () => {
      window.removeEventListener('focus', verifyOnReturn);
      document.removeEventListener('visibilitychange', verifyOnReturn);
      window.removeEventListener('storage', changedSession);
    };
  }, [refreshProfile]);

  useEffect(() => {
    if (userId) void refreshNotificationSubscription().catch(() => {});
  }, [userId, userRevision]);

  useEffect(() => {
    void refreshProfile();
  }, [refreshProfile]);

  useEffect(() => {
    const onSessionExpired = () => {
      setUser(null);
      replacePage('/login');
    };
    window.addEventListener('chandragiri:session-expired', onSessionExpired);
    return () => window.removeEventListener('chandragiri:session-expired', onSessionExpired);
  }, []);

  // Route protection
  useEffect(() => {
    if (loading || verificationError) return;
    const isLoginPage = pathname === '/login' || pathname === '/login/';
    if (!user && !isLoginPage) {
      replacePage('/login');
    } else if (user && isLoginPage) {
      replacePage('/dashboard');
    }
  }, [user, loading, pathname, verificationError]);

  const login = async (username: string, password: string) => {
    const res = await api.login(username, password);
    setToken(res.token, true);
    setUser(res.user);
    replacePage('/dashboard');
  };

  const logout = async () => {
    try {
      await api.logout();
      setUser(null);
      clearToken();
      replacePage('/login');
    } catch {
      showToast('Sign-out could not be confirmed. Check your connection and try Logout again.', true);
    }
  };

  const isAdmin = user?.role === 'admin';
  const isAuthenticated = !!user;

  return (
    <AuthContext.Provider
      value={{
        user,
        loading,
        isAuthenticated,
        isAdmin,
        login,
        logout,
        refreshProfile,
      }}
    >
      {verificationError && !user ? <div role="alert" className="min-h-screen flex flex-col items-center justify-center gap-4 p-6 text-center"><p>{verificationError}</p><button type="button" className="rounded-full bg-[#596B2F] px-6 py-3 font-bold text-white" onClick={() => void refreshProfile()}>Retry sign-in check</button></div> : children}
    </AuthContext.Provider>
  );
}

export function useAuth() {
  return useContext(AuthContext);
}
