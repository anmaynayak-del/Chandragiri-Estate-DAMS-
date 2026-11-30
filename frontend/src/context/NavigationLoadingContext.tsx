'use client';

import React, { createContext, useContext } from 'react';

interface NavLoadingContextType {
  startLoading: () => void;
}

const NavLoadingContext = createContext<NavLoadingContextType>({
  startLoading: () => {},
});

export function NavigationLoadingProvider({ children }: { children: React.ReactNode }) {
  return (
    <NavLoadingContext.Provider value={{ startLoading: () => {} }}>
      {children}
    </NavLoadingContext.Provider>
  );
}

export function useNavLoading() {
  return useContext(NavLoadingContext);
}
