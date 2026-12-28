import React, { useEffect, useState } from 'react';
import { Link, Navigate, useNavigate } from 'react-router-dom';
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

const EyeOpen: React.FC = () => (
  <svg className="h-4 w-4" viewBox="0 0 20 20" fill="currentColor">
    <path d="M10 12a2 2 0 100-4 2 2 0 000 4z"/>
    <path fillRule="evenodd" d="M.458 10C1.732 5.943 5.522 3 10 3s8.268 2.943 9.542 7c-1.274 4.057-5.064 7-9.542 7S1.732 14.057.458 10zM14 10a4 4 0 11-8 0 4 4 0 018 0z" clipRule="evenodd"/>
  </svg>
);

const EyeClosed: React.FC = () => (
  <svg className="h-4 w-4" viewBox="0 0 20 20" fill="currentColor">
    <path fillRule="evenodd" d="M3.28 2.22a.75.75 0 00-1.06 1.06l14.5 14.5a.75.75 0 101.06-1.06l-1.745-1.745a10.029 10.029 0 003.3-4.38 1.651 1.651 0 000-1.185A10.004 10.004 0 009.999 3a9.956 9.956 0 00-4.744 1.194L3.28 2.22zM7.752 6.69l1.092 1.092a2.5 2.5 0 013.374 3.373l1.091 1.092a4 4 0 00-5.557-5.557z" clipRule="evenodd"/>
    <path d="M10.748 13.93l2.523 2.523a9.987 9.987 0 01-3.27.547c-4.258 0-7.894-2.66-9.337-6.41a1.651 1.651 0 010-1.186A10.007 10.007 0 012.839 6.02L6.07 9.252a4 4 0 004.678 4.678z"/>
  </svg>
);

interface FloatInputProps {
  id: string; type: string; label: string; value: string;
  onChange: (v: string) => void; required?: boolean;
  autoComplete?: string; suffix?: React.ReactNode;
}
const FloatInput: React.FC<FloatInputProps> = ({ id, type, label, value, onChange, required, autoComplete, suffix }) => (
  <div className="relative">
    <input id={id} type={type} required={required} value={value} onChange={(e) => onChange(e.target.value)} placeholder=" " autoComplete={autoComplete}
      className="peer w-full rounded-lg border border-[#dadce0] bg-white px-4 pt-5 pb-2 pr-11 text-[14px] text-[#1f1f1f] outline-none transition-colors focus:border-[#1a73e8]" />
    <label htmlFor={id} className="pointer-events-none absolute left-4 top-1/2 -translate-y-1/2 text-[14px] text-[#80868b] transition-all duration-150 peer-focus:top-[11px] peer-focus:-translate-y-0 peer-focus:text-[11px] peer-focus:text-[#1a73e8] peer-[:not(:placeholder-shown)]:top-[11px] peer-[:not(:placeholder-shown)]:-translate-y-0 peer-[:not(:placeholder-shown)]:text-[11px]">
      {label}
    </label>
    {suffix && <div className="absolute right-3 top-1/2 -translate-y-1/2">{suffix}</div>}
  </div>
);

export const RegisterPage: React.FC = () => {
  const navigate = useNavigate();
  const { firebaseUser, loading, registerEmail, signIn, signingIn, authError, clearAuthError } = useAuth();

  // All useState hooks unconditionally at the top
  const [displayName, setDisplayName] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [confirm, setConfirm] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [showConfirm, setShowConfirm] = useState(false);
  const [localError, setLocalError] = useState<string | null>(null);

  // Bug 5 fix: clear stale error — MUST come before any early return
  useEffect(() => {
    clearAuthError();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Bug 2 fix: redirect authenticated users (after all hooks)
  if (!loading && firebaseUser) {
    return <Navigate to="/live" replace />;
  }

  if (loading) {
    return (
      <div className="flex h-screen w-screen items-center justify-center bg-white">
        <div className="h-5 w-5 animate-spin rounded-full border-2 border-blue-600 border-t-transparent" />
      </div>
    );
  }

  // Bug 6 fix: only navigate when registration succeeded
  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setLocalError(null);
    clearAuthError();
    if (password !== confirm) { setLocalError('Passwords do not match.'); return; }
    if (password.length < 6) { setLocalError('Password must be at least 6 characters.'); return; }
    await registerEmail(email, password, displayName);
    if (auth.currentUser) navigate('/live', { replace: true });
  };

  const handleGoogle = async () => {
    clearAuthError();
    setLocalError(null);
    await signIn();
    if (auth.currentUser) navigate('/live', { replace: true });
  };

  const error = localError || authError;

  return (
    <div className="flex min-h-screen w-full bg-[#f8f9fa]">

      {/* Left decorative panel */}
      <div className="hidden lg:flex lg:w-[420px] xl:w-[480px] flex-col justify-between bg-white border-r border-[#e8eaed] px-12 py-10 shrink-0">
        <div className="flex items-center gap-3">
          <div className="flex h-9 w-9 items-center justify-center rounded-xl bg-[#1a73e8]">
            <BusIcon className="h-5 w-5 text-white" />
          </div>
          <span className="text-[14px] font-semibold text-[#1f1f1f] tracking-tight">Casabus Transit Studio</span>
        </div>

        <div className="space-y-6">
          <p className="text-[20px] font-normal text-[#1f1f1f] leading-snug">Monitor. Predict. Control.</p>
          <p className="text-[14px] text-[#5f6368] leading-relaxed">
            Your Casablanca fleet at a glance — real-time positions, ML arrival predictions,
            CP-SAT headway optimization, and SUMO microsimulation in one platform.
          </p>
          {[
            'Real-time bus positions on live Casablanca streets',
            'XGBoost ETA predictions with Kalman bias correction',
            'CP-SAT holding optimization to prevent bunching',
            'Eclipse SUMO microscopic traffic simulation',
          ].map((feat) => (
            <div key={feat} className="flex items-start gap-3">
              <div className="mt-0.5 flex h-5 w-5 shrink-0 items-center justify-center rounded-full bg-[#e8f0fe]">
                <svg className="h-3 w-3 text-[#1a73e8]" viewBox="0 0 12 12" fill="none">
                  <path d="M2 6l3 3 5-5" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round"/>
                </svg>
              </div>
              <span className="text-[13px] text-[#3c4043] leading-relaxed">{feat}</span>
            </div>
          ))}
        </div>

        <p className="text-[11px] text-[#80868b]">ALSA Casablanca · Real-time operations platform</p>
      </div>

      {/* Right: registration form */}
      <div className="flex flex-1 flex-col items-center justify-center px-6 py-12">
        <div className="w-full max-w-[400px]">

          <div className="mb-8 flex items-center gap-3 lg:hidden">
            <div className="flex h-8 w-8 items-center justify-center rounded-xl bg-[#1a73e8]">
              <BusIcon className="h-4 w-4 text-white" />
            </div>
            <span className="text-[13px] font-semibold text-[#1f1f1f]">Casabus Transit Studio</span>
          </div>

          <h1 className="text-[26px] font-normal text-[#1f1f1f] leading-tight">Create your account</h1>
          <p className="mt-1 mb-8 text-[14px] text-[#5f6368]">Start with Dispatcher access · upgrade to Admin in Settings</p>

          {error && (
            <div className="mb-5 flex items-start gap-3 rounded-xl border border-[#f5c6c6] bg-[#fce8e6] px-4 py-3">
              <svg className="mt-0.5 h-4 w-4 shrink-0 text-[#c5221f]" viewBox="0 0 20 20" fill="currentColor">
                <path fillRule="evenodd" d="M18 10A8 8 0 1 1 2 10a8 8 0 0 1 16 0zm-7-4a1 1 0 1 1-2 0 1 1 0 0 1 2 0zm-1 9a1 1 0 0 1-1-1V9a1 1 0 1 1 2 0v5a1 1 0 0 1-1 1z" clipRule="evenodd"/>
              </svg>
              <span className="text-[13px] text-[#c5221f]">{error}</span>
            </div>
          )}

          <button type="button" onClick={() => void handleGoogle()} disabled={signingIn}
            className="flex w-full items-center justify-center gap-3 rounded-full border border-[#dadce0] bg-white px-6 py-3 text-[14px] font-medium text-[#3c4043] shadow-sm transition-shadow hover:shadow-md disabled:opacity-50 disabled:cursor-not-allowed cursor-pointer">
            <svg viewBox="0 0 24 24" className="h-[18px] w-[18px] shrink-0">
              <path fill="#4285F4" d="M22.56 12.25c0-.78-.07-1.53-.2-2.25H12v4.26h5.92c-.26 1.37-1.04 2.53-2.21 3.31v2.77h3.57c2.08-1.92 3.28-4.74 3.28-8.09z"/>
              <path fill="#34A853" d="M12 23c2.97 0 5.46-.98 7.28-2.66l-3.57-2.77c-.98.66-2.23 1.06-3.71 1.06-2.86 0-5.29-1.93-6.16-4.53H2.18v2.84C3.99 20.53 7.7 23 12 23z"/>
              <path fill="#FBBC05" d="M5.84 14.09c-.22-.66-.35-1.36-.35-2.09s.13-1.43.35-2.09V7.07H2.18C1.43 8.55 1 10.22 1 12s.43 3.45 1.18 4.93l2.85-2.22.81-.62z"/>
              <path fill="#EA4335" d="M12 5.38c1.62 0 3.06.56 4.21 1.64l3.15-3.15C17.45 2.09 14.97 1 12 1 7.7 1 3.99 3.47 2.18 7.07l3.66 2.84c.87-2.6 3.3-4.53 6.16-4.53z"/>
            </svg>
            Sign up with Google
          </button>

          <div className="relative my-6 flex items-center gap-4">
            <div className="h-px flex-1 bg-[#e8eaed]" />
            <span className="text-[12px] font-medium text-[#80868b]">or</span>
            <div className="h-px flex-1 bg-[#e8eaed]" />
          </div>

          <form onSubmit={(e) => void handleSubmit(e)} className="space-y-4">
            <FloatInput id="reg-name" type="text" label="Full name" value={displayName} onChange={setDisplayName} required autoComplete="name"/>
            <FloatInput id="reg-email" type="email" label="Email address" value={email} onChange={setEmail} required autoComplete="email"/>
            <FloatInput id="reg-password" type={showPassword ? 'text' : 'password'} label="Password (min. 6 characters)" value={password} onChange={setPassword} required autoComplete="new-password"
              suffix={<button type="button" onClick={() => setShowPassword((v) => !v)} tabIndex={-1} className="p-1 text-[#80868b] hover:text-[#1f1f1f] cursor-pointer">{showPassword ? <EyeOpen/> : <EyeClosed/>}</button>}/>
            <FloatInput id="reg-confirm" type={showConfirm ? 'text' : 'password'} label="Confirm password" value={confirm} onChange={setConfirm} required autoComplete="new-password"
              suffix={<button type="button" onClick={() => setShowConfirm((v) => !v)} tabIndex={-1} className="p-1 text-[#80868b] hover:text-[#1f1f1f] cursor-pointer">{showConfirm ? <EyeOpen/> : <EyeClosed/>}</button>}/>

            {password.length > 0 && password.length < 6 && (
              <p className="text-[12px] text-[#c5221f]">Password must be at least 6 characters.</p>
            )}

            <div className="flex items-center justify-between pt-2">
              <Link to="/login" className="text-[14px] font-medium text-[#1a73e8] hover:underline">Sign in instead</Link>
              <button type="submit" disabled={signingIn} className="inline-flex items-center gap-2 rounded-full bg-[#1a73e8] px-6 py-2.5 text-[14px] font-medium text-white shadow-sm transition-colors hover:bg-[#1557b0] disabled:opacity-50 disabled:cursor-not-allowed cursor-pointer">
                {signingIn && <span className="h-3.5 w-3.5 animate-spin rounded-full border-2 border-white/40 border-t-white"/>}
                {signingIn ? 'Creating…' : 'Create account'}
              </button>
            </div>
          </form>
        </div>
      </div>
    </div>
  );
};
