export type UserRole = 'ADMIN' | 'PLANNER' | 'DISPATCHER';

export interface AuthUserProfile {
  id: number;
  uid: string;
  email: string;
  displayName: string;
  role: UserRole;
  assignedDepotId: string | null;
}

export interface RolePermissions {
  canManageUsers: boolean;
  canImportGtfs: boolean;
  canDraftOrPublishPlan: boolean;
  canManageFleet: boolean;
  canOperateLiveSim: boolean;
  canTriggerIncident: boolean;
  canApplyHold: boolean;
  canAuditCompliance: boolean;
}

export const ROLE_DESCRIPTIONS: Record<
  UserRole,
  { title: string; summary: string; badgeClass: string }
> = {
  ADMIN: {
    title: 'Admin',
    summary: 'Full platform governance: user roles, depots, GTFS imports, planning, fleet, and live SUMO controls.',
    badgeClass: 'text-blue-700 bg-blue-50 border-blue-200',
  },
  PLANNER: {
    title: 'Transit Planner',
    summary: 'Engineers timetables, validates cycle feasibility, builds vehicle blocks, and publishes plans to live ops.',
    badgeClass: 'text-emerald-700 bg-emerald-50 border-emerald-200',
  },
  DISPATCHER: {
    title: 'Live Dispatcher',
    summary: 'Operates live SUMO controls, triggers corridor incidents/reroutes, swaps reserve buses, and applies holds.',
    badgeClass: 'text-amber-700 bg-amber-50 border-amber-200',
  },
};

export function getPermissionsForRole(role: UserRole | null | undefined): RolePermissions {
  if (role === 'ADMIN') {
    return {
      canManageUsers: true,
      canImportGtfs: true,
      canDraftOrPublishPlan: true,
      canManageFleet: true,
      canOperateLiveSim: true,
      canTriggerIncident: true,
      canApplyHold: true,
      canAuditCompliance: true,
    };
  }
  if (role === 'PLANNER') {
    return {
      canManageUsers: false,
      canImportGtfs: false,
      canDraftOrPublishPlan: true,
      canManageFleet: true, // Can assign blocks and request depot reserves during planning
      canOperateLiveSim: false,
      canTriggerIncident: false,
      canApplyHold: false,
      canAuditCompliance: true,
    };
  }
  if (role === 'DISPATCHER') {
    return {
      canManageUsers: false,
      canImportGtfs: false,
      canDraftOrPublishPlan: false,
      canManageFleet: true,
      canOperateLiveSim: true,
      canTriggerIncident: true,
      canApplyHold: true,
      canAuditCompliance: true,
    };
  }
  return {
    canManageUsers: false,
    canImportGtfs: false,
    canDraftOrPublishPlan: false,
    canManageFleet: false,
    canOperateLiveSim: false,
    canTriggerIncident: false,
    canApplyHold: false,
    canAuditCompliance: true,
  };
}

export function isRoleAllowed(
  role: UserRole | null | undefined,
  allowedRoles: readonly UserRole[]
): boolean {
  if (!role) return false;
  return allowedRoles.includes(role);
}
