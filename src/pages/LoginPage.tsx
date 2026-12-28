import React, { useEffect, useState } from 'react';
import { Link, Navigate, useLocation, useNavigate } from 'react-router-dom';
import { auth } from '../lib/firebase';
import { useAuth } from '../context/AuthContext';

const BusIcon: React.FC<{ className?: string }> = ({ className }) => (
  <svg viewBox="0 0 24 24" fill="none" className={className} stroke="currentColor" strokeWidth="1.6">
    <rect x="2" y="5" width="20" height="13" rx="2.5" />
    <path d="M2 10h20M7 18v2M17 18v2M6 14h2M16 14h2" />
    <circle cx="7" cy="17" r="1" fill="currentColor" stroke="none" />
    <circle cx="17" cy="17" r="1" fill="currentColor" stroke="none" />
  </svg>
);

export const LoginPage: React.FC = () => {
  const navigate = useNavigate();
  const location = useLocation();
  const { firebaseUser, loading, signIn, signInEmail, signingIn, authError, clearAuthError } = useAuth();

  // All useState hooks unconditionally at the top (Rules of Hooks)
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);

  // Bug 5 fix: clear stale error from previous page — MUST come before any early return
  useEffect(() => {
    clearAuthError();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const from = (location.state as { from?: { pathname: string } })?.from?.pathname ?? '/live';

  // Bug 2 fix: redirect already-authenticated users (after all hooks)
  if (!loading && firebaseUser) {
    return <Navigate to={from} replace />;
  }

  if (loading) {
    return (
      <div className="flex h-screen w-screen items-center justify-center bg-white">
        <div className="h-5 w-5 animate-spin rounded-full border-2 border-blue-600 border-t-transparent" />
      </div>
    );
  }

  // Bug 1 fix: only navigate when sign-in actually succeeded
  const handleEmail = async (e: React.FormEvent) => {
    e.preventDefault();
    clearAuthError();
    await signInEmail(email, password);
    if (auth.currentUser) navigate(from, { replace: true });
  };

  const handleGoogle = async () => {
    clearAuthError();
    await signIn();
    if (auth.currentUser) navigate(from, { replace: true });
  };

  return (
    <div className="flex min-h-screen w-full bg-[#f8f9fa]">

      {/* Left decorative panel */}
      <div className="hidden lg:flex lg:w-[420px] xl:w-[480px] flex-col justify-between bg-white border-r border-[#e8eaed] px-12 py-10 shrink-0">
        <div className="flex items-center gap-3">
          <div className="flex h-9 w-9 items-center justify-center rounded-xl bg-[#1a73e8]">
            <BusIcon className="h-5 w-5 text-white" />
          </div>
          <span className="text-[14px] font-semibold text-[#1f1f1f] tracking-tight">
            Casabus Transit Studio
          </span>
        </div>

        <div className="space-y-8">
          {[
            { label: 'Active buses', value: '86', delta: '+3', color: '#1a73e8' },
            { label: 'On-time rate', value: '91%', delta: '+2.1%', color: '#137333' },
            { label: 'Bunching risk', value: '4', delta: '−2', color: '#b31412' },
          ].map((kpi) => (
            <div key={kpi.label} className="flex items-center gap-4 rounded-2xl border border-[#e8eaed] bg-[#f8f9fa] px-5 py-4">
              <div className="h-2 w-2 rounded-full shrink-0" style={{ backgroundColor: kpi.color }} />
              <div className="flex-1 min-w-0">
                <div className="text-[11px] font-medium text-[#80868b] uppercase tracking-wide">{kpi.label}</div>
                <div className="mt-0.5 text-[22px] font-bold text-[#1f1f1f] tabular-nums">{kpi.value}</div>
              </div>
              <span className="text-[12px] font-semibold text-[#137333] tabular-nums">{kpi.delta}</span>
            </div>
          ))}
        </div>

        <p className="text-[11px] text-[#80868b]">ALSA Casablanca · Real-time operations platform</p>
      </div>

      {/* Right: sign-in form */}
      <div className="flex flex-1 flex-col items-center justify-center px-6 py-12">
        <div className="w-full max-w-[400px]">

          <div className="mb-8 flex items-center gap-3 lg:hidden">
            <div className="flex h-8 w-8 items-center justify-center rounded-xl bg-[#1a73e8]">
              <BusIcon className="h-4 w-4 text-white" />
            </div>
            <span className="text-[13px] font-semibold text-[#1f1f1f]">Casabus Transit Studio</span>
          </div>

          <h1 className="text-[26px] font-normal text-[#1f1f1f] leading-tight">Sign in</h1>
          <p className="mt-1 mb-8 text-[14px] text-[#5f6368]">to continue to Casabus Transit Studio</p>

          {authError && (
            <div className="mb-5 flex items-start gap-3 rounded-xl border border-[#f5c6c6] bg-[#fce8e6] px-4 py-3">
              <svg className="mt-0.5 h-4 w-4 shrink-0 text-[#c5221f]" viewBox="0 0 20 20" fill="currentColor">
                <path fillRule="evenodd" d="M18 10A8 8 0 1 1 2 10a8 8 0 0 1 16 0zm-7-4a1 1 0 1 1-2 0 1 1 0 0 1 2 0zm-1 9a1 1 0 0 1-1-1V9a1 1 0 1 1 2 0v5a1 1 0 0 1-1 1z" clipRule="evenodd" />
              </svg>
              <span className="text-[13px] text-[#c5221f]">{authError}</span>
            </div>
          )}

          <button
            type="button"
            onClick={() => void handleGoogle()}
            disabled={signingIn}
            className="flex w-full items-center justify-center gap-3 rounded-full border border-[#dadce0] bg-white px-6 py-3 text-[14px] font-medium text-[#3c4043] shadow-sm transition-shadow hover:shadow-md disabled:opacity-50 disabled:cursor-not-allowed cursor-pointer"
          >
            <svg viewBox="0 0 24 24" className="h-[18px] w-[18px] shrink-0">
              <path fill="#4285F4" d="M22.56 12.25c0-.78-.07-1.53-.2-2.25H12v4.26h5.92c-.26 1.37-1.04 2.53-2.21 3.31v2.77h3.57c2.08-1.92 3.28-4.74 3.28-8.09z"/>
              <path fill="#34A853" d="M12 23c2.97 0 5.46-.98 7.28-2.66l-3.57-2.77c-.98.66-2.23 1.06-3.71 1.06-2.86 0-5.29-1.93-6.16-4.53H2.18v2.84C3.99 20.53 7.7 23 12 23z"/>
              <path fill="#FBBC05" d="M5.84 14.09c-.22-.66-.35-1.36-.35-2.09s.13-1.43.35-2.09V7.07H2.18C1.43 8.55 1 10.22 1 12s.43 3.45 1.18 4.93l2.85-2.22.81-.62z"/>
              <path fill="#EA4335" d="M12 5.38c1.62 0 3.06.56 4.21 1.64l3.15-3.15C17.45 2.09 14.97 1 12 1 7.7 1 3.99 3.47 2.18 7.07l3.66 2.84c.87-2.6 3.3-4.53 6.16-4.53z"/>
            </svg>
            Sign in with Google
          </button>

          <div className="relative my-6 flex items-center gap-4">
            <div className="h-px flex-1 bg-[#e8eaed]" />
            <span className="text-[12px] font-medium text-[#80868b]">or</span>
            <div className="h-px flex-1 bg-[#e8eaed]" />
          </div>

          <form onSubmit={(e) => void handleEmail(e)} className="space-y-5">
            <div className="relative">
              <input
                id="login-email"
                type="email"
                required
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                placeholder=" "
                className="peer w-full rounded-lg border border-[#dadce0] bg-white px-4 pt-5 pb-2 text-[14px] text-[#1f1f1f] outline-none transition-colors focus:border-[#1a73e8]"
              />
              <label htmlFor="login-email" className="pointer-events-none absolute left-4 top-1/2 -translate-y-1/2 text-[14px] text-[#80868b] transition-all duration-150 peer-focus:top-[11px] peer-focus:-translate-y-0 peer-focus:text-[11px] peer-focus:text-[#1a73e8] peer-[:not(:placeholder-shown)]:top-[11px] peer-[:not(:placeholder-shown)]:-translate-y-0 peer-[:not(:placeholder-shown)]:text-[11px]">
                Email address
              </label>
            </div>

            <div className="relative">
              <input
                id="login-password"
                type={showPassword ? 'text' : 'password'}
                required
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                placeholder=" "
                className="peer w-full rounded-lg border border-[#dadce0] bg-white px-4 pt-5 pb-2 pr-11 text-[14px] text-[#1f1f1f] outline-none transition-colors focus:border-[#1a73e8]"
              />
              <label htmlFor="login-password" className="pointer-events-none absolute left-4 top-1/2 -translate-y-1/2 text-[14px] text-[#80868b] transition-all duration-150 peer-focus:top-[11px] peer-focus:-translate-y-0 peer-focus:text-[11px] peer-focus:text-[#1a73e8] peer-[:not(:placeholder-shown)]:top-[11px] peer-[:not(:placeholder-shown)]:-translate-y-0 peer-[:not(:placeholder-shown)]:text-[11px]">
                Password
              </label>
              <button type="button" onClick={() => setShowPassword((v) => !v)} tabIndex={-1} className="absolute right-3 top-1/2 -translate-y-1/2 p-1 text-[#80868b] hover:text-[#1f1f1f] cursor-pointer">
                {showPassword ? (
                  <svg className="h-4 w-4" viewBox="0 0 20 20" fill="currentColor"><path d="M10 12a2 2 0 100-4 2 2 0 000 4z"/><path fillRule="evenodd" d="M.458 10C1.732 5.943 5.522 3 10 3s8.268 2.943 9.542 7c-1.274 4.057-5.064 7-9.542 7S1.732 14.057.458 10zM14 10a4 4 0 11-8 0 4 4 0 018 0z" clipRule="evenodd"/></svg>
                ) : (
                  <svg className="h-4 w-4" viewBox="0 0 20 20" fill="currentColor"><path fillRule="evenodd" d="M3.28 2.22a.75.75 0 00-1.06 1.06l14.5 14.5a.75.75 0 101.06-1.06l-1.745-1.745a10.029 10.029 0 003.3-4.38 1.651 1.651 0 000-1.185A10.004 10.004 0 009.999 3a9.956 9.956 0 00-4.744 1.194L3.28 2.22zM7.752 6.69l1.092 1.092a2.5 2.5 0 013.374 3.373l1.091 1.092a4 4 0 00-5.557-5.557z" clipRule="evenodd"/><path d="M10.748 13.93l2.523 2.523a9.987 9.987 0 01-3.27.547c-4.258 0-7.894-2.66-9.337-6.41a1.651 1.651 0 010-1.186A10.007 10.007 0 012.839 6.02L6.07 9.252a4 4 0 004.678 4.678z"/></svg>
                )}
              </button>
            </div>

            <div className="flex items-center justify-between pt-1">
              <Link to="/register" className="text-[14px] font-medium text-[#1a73e8] hover:underline">
                Create account
              </Link>
              <button type="submit" disabled={signingIn} className="inline-flex items-center gap-2 rounded-full bg-[#1a73e8] px-6 py-2.5 text-[14px] font-medium text-white shadow-sm transition-colors hover:bg-[#1557b0] disabled:opacity-50 disabled:cursor-not-allowed cursor-pointer">
                {signingIn && <span className="h-3.5 w-3.5 animate-spin rounded-full border-2 border-white/40 border-t-white" />}
                {signingIn ? 'Signing in…' : 'Next'}
              </button>
            </div>
          </form>
        </div>
      </div>
    </div>
  );
};
