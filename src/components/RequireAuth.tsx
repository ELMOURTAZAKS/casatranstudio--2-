import React, { useEffect, useState } from 'react';
import { Navigate, useLocation } from 'react-router-dom';
import { useAuth } from '../context/AuthContext';

/**
 * Guards protected routes.
 *
 * While Firebase resolves auth state we show a minimal spinner.
 * After 2 s without resolution we surface a "Sign in" prompt so
 * users on a slow connection don't stare at a blank page.
 * Once resolved, unauthenticated users are redirected to /login with
 * the intended destination preserved for post-login redirect.
 */
export const RequireAuth: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const { firebaseUser, loading } = useAuth();
  const location = useLocation();
  const [showSignInPrompt, setShowSignInPrompt] = useState(false);
  const [hardTimeout, setHardTimeout] = useState(false);

  // After 1.5 s of loading, reveal a sign-in link so users aren't stuck
  useEffect(() => {
    if (!loading) return;
    const t = setTimeout(() => setShowSignInPrompt(true), 1500);
    return () => clearTimeout(t);
  }, [loading]);

  // After 4 s, force past the loading state entirely and redirect to login
  useEffect(() => {
    if (!loading) return;
    const t = setTimeout(() => setHardTimeout(true), 4000);
    return () => clearTimeout(t);
  }, [loading]);

  // Hard timeout — redirect to login so user is never stuck
  if (hardTimeout && loading && !firebaseUser) {
    return <Navigate to="/login" state={{ from: location }} replace />;
  }

  if (loading && !hardTimeout) {
    return (
      <div className="flex h-screen w-screen flex-col items-center justify-center gap-4 bg-[#f8f9fa]">
        <div className="h-5 w-5 animate-spin rounded-full border-2 border-[#1a73e8] border-t-transparent" />
        {showSignInPrompt && (
          <div className="text-center space-y-1">
            <p className="text-[13px] text-[#5f6368]">Taking longer than usual…</p>
            <a
              href="/login"
              className="text-[13px] font-medium text-[#1a73e8] hover:underline"
            >
              Go to Sign In
            </a>
          </div>
        )}
      </div>
    );
  }

  if (!firebaseUser) {
    return <Navigate to="/login" state={{ from: location }} replace />;
  }

  return <>{children}</>;
};
