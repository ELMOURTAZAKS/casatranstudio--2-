import type { Request, Response, NextFunction } from 'express';
import type { DecodedIdToken } from 'firebase-admin/auth';
import { adminAuth } from '../lib/firebase-admin.ts';
import { getOrCreateUser } from '../db/usersRepo.ts';
import { isRoleAllowed, type AuthUserProfile, type UserRole } from '../shared/rbacPolicy.ts';

export interface AuthRequest extends Request {
  user?: DecodedIdToken;
  userProfile?: AuthUserProfile;
}

export const requireAuth = async (
  req: AuthRequest,
  res: Response,
  next: NextFunction
): Promise<void> => {
  const authHeader = req.headers.authorization;
  if (!authHeader || !authHeader.startsWith('Bearer ')) {
    res.status(401).json({ error: 'Sign in with Google required to perform this action.' });
    return;
  }

  const token = authHeader.slice('Bearer '.length).trim();
  if (!token) {
    res.status(401).json({ error: 'Unauthorized: Empty token.' });
    return;
  }

  try {
    const decoded = await adminAuth.verifyIdToken(token);
    req.user = decoded;
    req.userProfile = await getOrCreateUser(
      decoded.uid,
      decoded.email ?? '',
      typeof decoded.name === 'string' ? decoded.name : undefined
    );
    next();
  } catch (error) {
    console.error('Error verifying Firebase ID token:', error);
    res.status(401).json({ error: 'Unauthorized: Invalid or expired session token.' });
  }
};

export const requireRole =
  (...allowedRoles: UserRole[]) =>
  (req: AuthRequest, res: Response, next: NextFunction): void => {
    const role = req.userProfile?.role;
    if (!isRoleAllowed(role, allowedRoles)) {
      res.status(403).json({
        error: `Forbidden: Requires one of roles [${allowedRoles.join(', ')}]. Your role is ${
          role ?? 'UNAUTHENTICATED'
        }.`,
      });
      return;
    }
    next();
  };
