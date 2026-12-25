import { count, desc, eq } from 'drizzle-orm';
import { db } from './index.ts';
import { users } from './schema.ts';
import type { AuthUserProfile, UserRole } from '../shared/rbacPolicy.ts';

const DEFAULT_ADMIN_EMAIL = 'samielmourtazak@gmail.com';

export async function getOrCreateUser(
  uid: string,
  email: string,
  displayName?: string
): Promise<AuthUserProfile> {
  try {
    const existing = await db.select().from(users).where(eq(users.uid, uid)).limit(1);
    if (existing.length > 0) {
      const updated = await db
        .update(users)
        .set({
          email,
          displayName: displayName || existing[0].displayName || email.split('@')[0] || 'Operator',
          lastLoginAt: new Date(),
        })
        .where(eq(users.uid, uid))
        .returning();
      const row = updated[0];
      return {
        id: row.id,
        uid: row.uid,
        email: row.email,
        displayName: row.displayName,
        role: (row.role as UserRole) || 'DISPATCHER',
        assignedDepotId: row.assignedDepotId,
      };
    }

    const totalCountRes = await db.select({ cnt: count() }).from(users);
    const isFirstUser = Number(totalCountRes[0]?.cnt ?? 0) === 0;
    const initialRole: UserRole =
      email.toLowerCase() === DEFAULT_ADMIN_EMAIL || isFirstUser ? 'ADMIN' : 'DISPATCHER';

    const inserted = await db
      .insert(users)
      .values({
        uid,
        email,
        displayName: displayName || email.split('@')[0] || 'Operator',
        role: initialRole,
      })
      .onConflictDoUpdate({
        target: users.uid,
        set: {
          email,
          lastLoginAt: new Date(),
        },
      })
      .returning();

    const row = inserted[0];
    return {
      id: row.id,
      uid: row.uid,
      email: row.email,
      displayName: row.displayName,
      role: (row.role as UserRole) || 'DISPATCHER',
      assignedDepotId: row.assignedDepotId,
    };
  } catch (error) {
    console.error('Database user upsert failed:', error);
    throw new Error('Failed to synchronize user account.', { cause: error });
  }
}

export async function listAllUsers(): Promise<AuthUserProfile[]> {
  try {
    const rows = await db.select().from(users).orderBy(desc(users.lastLoginAt));
    return rows.map((row) => ({
      id: row.id,
      uid: row.uid,
      email: row.email,
      displayName: row.displayName,
      role: (row.role as UserRole) || 'DISPATCHER',
      assignedDepotId: row.assignedDepotId,
    }));
  } catch (error) {
    console.error('Failed to list users:', error);
    throw new Error('Failed to load user directory.', { cause: error });
  }
}

export async function updateUserRoleAndDepot(
  targetUid: string,
  role: UserRole,
  assignedDepotId?: string | null
): Promise<AuthUserProfile | null> {
  try {
    const updated = await db
      .update(users)
      .set({
        role,
        ...(assignedDepotId !== undefined ? { assignedDepotId } : {}),
      })
      .where(eq(users.uid, targetUid))
      .returning();
    if (updated.length === 0) return null;
    const row = updated[0];
    return {
      id: row.id,
      uid: row.uid,
      email: row.email,
      displayName: row.displayName,
      role: (row.role as UserRole) || 'DISPATCHER',
      assignedDepotId: row.assignedDepotId,
    };
  } catch (error) {
    console.error('Failed to update user role:', error);
    throw new Error('Failed to update user role.', { cause: error });
  }
}
