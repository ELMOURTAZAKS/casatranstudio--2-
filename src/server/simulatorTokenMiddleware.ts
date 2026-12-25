import type { Request, Response, NextFunction } from 'express';

/**
 * Factory that returns Express middleware enforcing the X-Internal-Token header
 * on the Simulator Worker's mutating endpoints (/api/gtfs/import,
 * /api/gtfs/reset-casablanca).
 *
 * When the token is empty or undefined (local dev mode without secrets) the
 * middleware is a no-op — every caller is allowed through. When a non-empty
 * token is configured, only requests carrying the matching X-Internal-Token
 * header are permitted; all others receive 403 JSON.
 *
 * The factory approach makes the token value injectable in unit tests without
 * touching process.env.
 */
export function makeInternalTokenMiddleware(
  token: string | undefined
): (req: Request, res: Response, next: NextFunction) => void {
  const configured = (token ?? '').trim();

  return function requireInternalToken(
    req: Request,
    res: Response,
    next: NextFunction
  ): void {
    if (!configured) {
      // Dev mode: no token configured — allow all callers.
      next();
      return;
    }
    const supplied = req.headers['x-internal-token'];
    if (supplied === configured) {
      next();
      return;
    }
    res.status(403).json({
      error: 'forbidden',
      message:
        'Missing or invalid X-Internal-Token. This endpoint is internal to the platform.',
    });
  };
}
