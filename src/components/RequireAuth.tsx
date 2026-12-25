import React from 'react';
import { Navigate, useLocation } from 'react-router-dom';
import { useAuth } from '../context/AuthContext';

/**
 * Wraps protected routes. While Firebase resolves the auth state (loading=true)
 * we show nothing to avoid a flash of the login page on page refresh.
 * Once resolved, unauthenticated users are redirected to /login with the
 * intended destination saved so we can send them back after sign-in.
 */
export const RequireAuth: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const { firebaseUser, loading } = useAuth();
  const location = useLocation();

  // Still resolving Firebase auth state — render nothing (avoids flicker)
  if (loading) {
    return (
      <div className="flex h-screen w-screen items-center justify-center bg-slate-50">
        <div className="h-6 w-6 animate-spin rounded-full border-2 border-blue-600 border-t-transparent" />
      </div>
    );
  }

  if (!firebaseUser) {
    // Save where they were trying to go so we can redirect back after login
    return <Navigate to="/login" state={{ from: location }} replace />;
  }

  return <>{children}</>;
};
