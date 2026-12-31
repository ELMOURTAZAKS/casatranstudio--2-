import Keycloak from 'keycloak-js';
import { apiUrl } from './apiConfig';

export const identity = new Keycloak({
  url:      (import.meta.env.VITE_KEYCLOAK_URL      as string | undefined) ?? 'http://localhost:8180',
  realm:    (import.meta.env.VITE_KEYCLOAK_REALM    as string | undefined) ?? 'casabus',
  clientId: (import.meta.env.VITE_KEYCLOAK_CLIENT_ID as string | undefined) ?? 'casabus-web',
});

let initialization: Promise<boolean> | undefined;

export const initializeIdentity = (): Promise<boolean> =>
  (initialization ??= identity.init({
    onLoad: 'check-sso',
    pkceMethod: 'S256',
    checkLoginIframe: false,
    // Enables silent token refresh via hidden iframe — requires public/silent-check-sso.html
    silentCheckSsoRedirectUri: window.location.origin + '/silent-check-sso.html',
    redirectUri: window.location.origin + '/',
  }));

export async function authFetch(input: string, init: RequestInit = {}): Promise<Response> {
  await initializeIdentity();
  const target = new URL(apiUrl(input), window.location.origin);
  if (target.origin !== window.location.origin) {
    throw new Error('API must use the application origin');
  }
  const headers = new Headers(init.headers);
  if (identity.authenticated) {
    // Refresh if token expires within 60 seconds
    await identity.updateToken(60).catch(() => {
      void identity.logout();
      throw new Error('Session expired — please sign in again');
    });
    headers.set('Authorization', 'Bearer ' + identity.token);
  }
  if (typeof init.body === 'string' && !headers.has('Content-Type')) {
    headers.set('Content-Type', 'application/json');
  }
  return fetch(target, { ...init, headers });
}
