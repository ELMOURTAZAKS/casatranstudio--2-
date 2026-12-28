import React, { createContext, useCallback, useContext, useEffect, useState } from 'react';
import { onAuthStateChanged, type User } from 'firebase/auth';
import { auth, authFetch, logOut, signInWithGoogle, signInWithEmail, registerWithEmail } from '../lib/firebase';
import {
  getPermissionsForRole,
  type AuthUserProfile,
  type RolePermissions,
} from '../shared/rbacPolicy';
import { classifySession, type SessionState } from '../shared/sessionState';

interface AuthContextValue {
  firebaseUser: User | null;
  profile: AuthUserProfile | null;
  permissions: RolePermissions;
  sessionState: SessionState;
  loading: boolean;
  signingIn: boolean;
  authError: string | null;
  signIn: () => Promise<void>;
  signInEmail: (email: string, password: string) => Promise<void>;
  registerEmail: (email: string, password: string, displayName: string) => Promise<void>;
  signOut: () => Promise<void>;
  refreshProfile: () => Promise<void>;
  clearAuthError: () => void;
}

const GUEST_PERMISSIONS = getPermissionsForRole(null);

const AuthContext = createContext<AuthContextValue>({
  firebaseUser: null,
  profile: null,
  permissions: GUEST_PERMISSIONS,
  sessionState: { outcome: 'ok', reason: null },
  loading: true,
  signingIn: false,
  authError: null,
  signIn: async () => {},
  signInEmail: async () => {},
  registerEmail: async () => {},
  signOut: async () => {},
  refreshProfile: async () => {},
  clearAuthError: () => {},
});

export const AuthProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const [firebaseUser, setFirebaseUser] = useState<User | null>(null);
  const [profile, setProfile] = useState<AuthUserProfile | null>(null);
  const [permissions, setPermissions] = useState<RolePermissions>(GUEST_PERMISSIONS);
  const [sessionState, setSessionState] = useState<SessionState>({ outcome: 'ok', reason: null });
  const [loading, setLoading] = useState(true);
  const [signingIn, setSigningIn] = useState(false);
  const [authError, setAuthError] = useState<string | null>(null);

  const loadProfile = useCallback(async (user: User | null) => {
    if (!user) {
      setProfile(null);
      setPermissions(GUEST_PERMISSIONS);
      setSessionState({ outcome: 'ok', reason: null });
      setLoading(false);
      return;
    }

    try {
      // 5-second timeout — if Spring is slow (JWK cold start, network blip),
      // we still resolve loading so the app doesn't hang indefinitely.
      const res = await authFetch('/api/v1/auth/me', {
        signal: AbortSignal.timeout(5000),
      });
      if (res.ok) {
        const data = (await res.json()) as {
          user: AuthUserProfile;
          permissions: RolePermissions;
        };
        setProfile(data.user);
        setPermissions(data.permissions);
        setSessionState({ outcome: 'ok', reason: null });
        setAuthError(null);
      } else {
        setProfile(null);
        setPermissions(GUEST_PERMISSIONS);
        setSessionState(classifySession(res.status, null));
      }
    } catch (err) {
      // Network/backend error or timeout — keep the Firebase identity so
      // the user stays on the app with limited permissions.
      setProfile(null);
      setPermissions(GUEST_PERMISSIONS);
      setSessionState(classifySession(null, err));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    // Safety net: if Firebase SDK never fires onAuthStateChanged (blocked
    // network, bad config), clear loading after 6 s so the app isn't frozen.
    const fallback = setTimeout(() => {
      setLoading((prev) => {
        if (prev) {
          setSessionState(classifySession(null, new Error('Firebase auth timed out')));
        }
        return false;
      });
    }, 6000);
    return () => clearTimeout(fallback);
  }, []);

  useEffect(() => {
    // Track previous uid so we skip the /auth/me refetch when Firebase only
    // refreshes the token (fires onAuthStateChanged every hour). A uid change
    // means a real sign-in/sign-out event that needs a profile reload.
    let previousUid: string | null = null;
    const unsubscribe = onAuthStateChanged(auth, (user) => {
      setFirebaseUser(user);
      const newUid = user?.uid ?? null;
      if (newUid !== previousUid) {
        previousUid = newUid;
        void loadProfile(user);
      }
    });
    return () => unsubscribe();
  }, [loadProfile]);

  const signIn = useCallback(async () => {
    setSigningIn(true);
    setAuthError(null);
    try {
      const cred = await signInWithGoogle();
      await loadProfile(cred.user);
    } catch (err) {
      const code = (err as { code?: string })?.code;
      if (code === 'auth/popup-closed-by-user') {
        setAuthError('Sign-in was cancelled.');
      } else {
        setAuthError(err instanceof Error ? err.message : 'Unable to sign in with Google.');
      }
    } finally {
      setSigningIn(false);
    }
  }, [loadProfile]);

  const signInEmail = useCallback(async (email: string, password: string) => {
    setSigningIn(true);
    setAuthError(null);
    try {
      const cred = await signInWithEmail(email, password);
      await loadProfile(cred.user);
    } catch (err) {
      const code = (err as { code?: string })?.code;
      const msg = code === 'auth/invalid-credential' || code === 'auth/wrong-password'
        ? 'Incorrect email or password.'
        : code === 'auth/user-not-found'
        ? 'No account found with this email.'
        : err instanceof Error ? err.message : 'Sign-in failed.';
      setAuthError(msg);
    } finally {
      setSigningIn(false);
    }
  }, [loadProfile]);

  const registerEmail = useCallback(async (email: string, password: string, displayName: string) => {
    setSigningIn(true);
    setAuthError(null);
    try {
      const cred = await registerWithEmail(email, password, displayName);
      await loadProfile(cred.user);
    } catch (err) {
      const code = (err as { code?: string })?.code;
      const msg = code === 'auth/email-already-in-use'
        ? 'An account with this email already exists.'
        : code === 'auth/weak-password'
        ? 'Password must be at least 6 characters.'
        : err instanceof Error ? err.message : 'Registration failed.';
      setAuthError(msg);
    } finally {
      setSigningIn(false);
    }
  }, [loadProfile]);

  const signOut = useCallback(async () => {
    await logOut();
    setProfile(null);
    setPermissions(GUEST_PERMISSIONS);
  }, []);

  const refreshProfile = useCallback(async () => {
    await loadProfile(auth.currentUser);
  }, [loadProfile]);

  return (
    <AuthContext.Provider
      value={{
        firebaseUser,
        profile,
        permissions,
        sessionState,
        loading,
        signingIn,
        authError,
        signIn,
        signInEmail,
        registerEmail,
        signOut,
        refreshProfile,
        clearAuthError: () => setAuthError(null),
      }}
    >
      {children}
    </AuthContext.Provider>
  );
};

export function useAuth() {
  return useContext(AuthContext);
}
