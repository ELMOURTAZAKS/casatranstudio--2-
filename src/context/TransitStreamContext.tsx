import React, { createContext, useContext } from 'react';
import { useTransitStream } from '../hooks/useTransitStream';

type TransitStreamValue = ReturnType<typeof useTransitStream>;

const TransitStreamContext = createContext<TransitStreamValue | null>(null);

export const TransitStreamProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const stream = useTransitStream();
  return (
    <TransitStreamContext.Provider value={stream}>{children}</TransitStreamContext.Provider>
  );
};

export function useTransit(): TransitStreamValue {
  const ctx = useContext(TransitStreamContext);
  if (!ctx) {
    throw new Error('useTransit must be used within TransitStreamProvider');
  }
  return ctx;
}
