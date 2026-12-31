/**
 * Legacy compatibility shim — Firebase has been replaced by Keycloak.
 * This file re-exports authFetch from keycloak.ts so any remaining imports
 * of `../lib/firebase` continue to work without modification.
 * Remove this file after confirming no consumers remain.
 */
export { authFetch } from './keycloak';
