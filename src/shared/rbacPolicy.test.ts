import test from 'node:test';
import assert from 'node:assert/strict';
import { getPermissionsForRole, isRoleAllowed } from './rbacPolicy.ts';

test('getPermissionsForRole grants appropriate capabilities per role', () => {
  const guest = getPermissionsForRole(null);
  assert.equal(guest.canAuditCompliance, true);
  assert.equal(guest.canOperateLiveSim, false);
  assert.equal(guest.canDraftOrPublishPlan, false);
  assert.equal(guest.canManageUsers, false);

  const dispatcher = getPermissionsForRole('DISPATCHER');
  assert.equal(dispatcher.canOperateLiveSim, true);
  assert.equal(dispatcher.canTriggerIncident, true);
  assert.equal(dispatcher.canManageFleet, true);
  assert.equal(dispatcher.canDraftOrPublishPlan, false);
  assert.equal(dispatcher.canManageUsers, false);

  const planner = getPermissionsForRole('PLANNER');
  assert.equal(planner.canDraftOrPublishPlan, true);
  assert.equal(planner.canManageFleet, true);
  assert.equal(planner.canOperateLiveSim, false);
  assert.equal(planner.canTriggerIncident, false);

  const admin = getPermissionsForRole('ADMIN');
  assert.equal(admin.canOperateLiveSim, true);
  assert.equal(admin.canDraftOrPublishPlan, true);
  assert.equal(admin.canManageFleet, true);
  assert.equal(admin.canManageUsers, true);
});

test('isRoleAllowed enforces allow-list strictly', () => {
  assert.equal(isRoleAllowed('PLANNER', ['ADMIN', 'PLANNER']), true);
  assert.equal(isRoleAllowed('DISPATCHER', ['ADMIN', 'PLANNER']), false);
});
