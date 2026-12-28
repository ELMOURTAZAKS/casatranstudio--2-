import React, { useCallback, useEffect, useState } from 'react';
import { RefreshCw, Shield, Users, Warehouse } from 'lucide-react';
import { useAuth } from '../context/AuthContext';
import { useTransit } from '../context/TransitStreamContext';
import { apiUrl } from '../lib/apiConfig';
import { authFetch } from '../lib/firebase';
import type { AuthUserProfile, UserRole } from '../shared/rbacPolicy';

interface DepotRow {
  depotId: string;
  name: string;
  lat: number;
  lng: number;
  capacity: number;
}

interface AuditLogRow {
  actorEmail: string;
  actorRole: string;
  actionType: string;
  targetId: string;
  recordedAt: string;
}

export const AdminPage: React.FC = () => {
  const { profile } = useAuth();
  const { pushNotice } = useTransit();

  const [users, setUsers] = useState<AuthUserProfile[]>([]);
  const [depots, setDepots] = useState<DepotRow[]>([]);
  const [audits, setAudits] = useState<AuditLogRow[]>([]);
  const [loading, setLoading] = useState(true);

  const loadAll = useCallback(async () => {
    setLoading(true);
    try {
      const [depotsRes, auditsRes] = await Promise.all([
        authFetch('/api/v1/depots'),
        authFetch('/api/v1/telemetry/audit-logs'),
      ]);
      if (depotsRes.ok) setDepots(await depotsRes.json());
      if (auditsRes.ok) setAudits(await auditsRes.json());

      if (profile?.role === 'ADMIN') {
        const usersRes = await authFetch('/api/v1/admin/users');
        if (usersRes.ok) setUsers(await usersRes.json());
      }
    } finally {
      setLoading(false);
    }
  }, [profile?.role]);

  useEffect(() => {
    void loadAll();
  }, [loadAll]);

  const handleUpdateRole = async (uid: string, role: UserRole, assignedDepotId: string | null) => {
    const res = await authFetch(`/api/v1/admin/users/${encodeURIComponent(uid)}/role`, {
      method: 'PATCH',
      body: JSON.stringify({ role, assignedDepotId }),
    });
    if (res.ok) {
      pushNotice('info', `Updated operator role to ${role}.`);
      await loadAll();
    } else {
      const d = (await res.json().catch(() => ({}))) as { error?: string };
      pushNotice('error', d.error || 'Failed to update role.');
    }
  };

  if (profile?.role !== 'ADMIN') {
    return (
      <div className="h-full overflow-y-auto bg-slate-50 p-6">
        <div className="mx-auto max-w-2xl rounded-xl border border-slate-200 bg-white p-8 text-center space-y-2">
          <Shield className="mx-auto h-8 w-8 text-slate-400" />
          <h1 className="text-base font-bold text-slate-900">Administrator Access Required</h1>
          <p className="text-xs text-slate-600">
            Sign in with an <span className="font-mono font-semibold">ADMIN</span> account to manage operator roles and system RBAC.
          </p>
        </div>
      </div>
    );
  }

  return (
    <div className="h-full overflow-y-auto bg-slate-50 p-6 text-slate-900">
      <div className="mx-auto max-w-6xl space-y-5">
        <div className="flex items-center justify-between">
          <div>
            <h1 className="text-lg font-bold tracking-tight text-slate-900">
              System Administration, RBAC &amp; Audit Trail
            </h1>
            <p className="text-xs text-slate-500">
              Manage PostgreSQL user roles (Admin, Planner, Dispatcher), Casablanca bus depots, and MongoDB action audit logs
            </p>
          </div>
          <button
            type="button"
            onClick={() => void loadAll()}
            disabled={loading}
            className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3.5 py-2 text-xs font-semibold text-slate-700 hover:bg-slate-50 cursor-pointer"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} />
            Refresh
          </button>
        </div>

        {/* Users & RBAC */}
        <div className="rounded-xl border border-slate-200 bg-white p-5 space-y-3">
          <div className="flex items-center gap-2">
            <Users className="h-4 w-4 text-blue-600" />
            <h2 className="text-sm font-bold text-slate-900">
              Operator Directory &amp; Role Assignments ({users.length})
            </h2>
          </div>
          <div className="overflow-x-auto max-h-64 overflow-y-auto">
            <table className="w-full text-left text-xs">
              <thead>
                <tr className="border-b border-slate-200 text-slate-500">
                  <th className="py-2 font-medium">Operator</th>
                  <th className="py-2 font-medium">Email</th>
                  <th className="py-2 font-medium">Role</th>
                  <th className="py-2 font-medium">Assigned Depot</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {users.map((u) => (
                  <tr key={u.uid}>
                    <td className="py-2.5 font-semibold text-slate-900">{u.displayName}</td>
                    <td className="py-2.5 font-mono text-slate-600">{u.email}</td>
                    <td className="py-2.5">
                      <select
                        value={u.role}
                        onChange={(e) =>
                          void handleUpdateRole(
                            u.uid,
                            e.target.value as UserRole,
                            u.assignedDepotId
                          )
                        }
                        className="rounded-md border border-slate-300 bg-white px-2.5 py-1 text-xs font-semibold text-slate-900"
                      >
                        <option value="ADMIN">ADMIN</option>
                        <option value="PLANNER">PLANNER</option>
                        <option value="DISPATCHER">DISPATCHER</option>
                      </select>
                    </td>
                    <td className="py-2.5">
                      <select
                        value={u.assignedDepotId ?? ''}
                        onChange={(e) =>
                          void handleUpdateRole(u.uid, u.role, e.target.value || null)
                        }
                        className="rounded-md border border-slate-300 bg-white px-2.5 py-1 text-xs text-slate-800"
                      >
                        <option value="">All Depots (Network Wide)</option>
                        {depots.map((d) => (
                          <option key={d.depotId} value={d.depotId}>
                            {d.name}
                          </option>
                        ))}
                      </select>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>

        {/* Depots & Operator Audit */}
        <div className="grid grid-cols-1 gap-5 lg:grid-cols-2">
          <div className="rounded-xl border border-slate-200 bg-white p-5 space-y-3">
            <div className="flex items-center gap-2">
              <Warehouse className="h-4 w-4 text-blue-600" />
              <h2 className="text-sm font-bold text-slate-900">
                Casablanca Bus Depots ({depots.length})
              </h2>
            </div>
            <div className="divide-y divide-slate-100 text-xs max-h-64 overflow-y-auto">
              {depots.map((d) => (
                <div key={d.depotId} className="py-2.5 flex items-center justify-between">
                  <div>
                    <div className="font-semibold text-slate-900">{d.name}</div>
                    <div className="font-mono text-[11px] text-slate-400">
                      {d.lat.toFixed(4)}, {d.lng.toFixed(4)}
                    </div>
                  </div>
                  <span className="font-mono font-semibold text-slate-700 tabular-nums">
                    Cap {d.capacity} buses
                  </span>
                </div>
              ))}
            </div>
          </div>

          <div className="rounded-xl border border-slate-200 bg-white p-5 space-y-3">
            <h2 className="text-sm font-bold text-slate-900">
              Recent Operator Audit Actions ({audits.length})
            </h2>
            {audits.length === 0 ? (
              <div className="rounded-lg border border-dashed border-slate-200 p-6 text-center text-xs text-slate-500">
                No operator actions recorded in this session yet.
              </div>
            ) : (
              <div className="max-h-64 overflow-y-auto divide-y divide-slate-100 text-xs">
                {audits.map((a, idx) => (
                  <div key={`${a.recordedAt}-${idx}`} className="py-2 space-y-0.5">
                    <div className="flex items-center justify-between">
                      <span className="font-semibold text-blue-700">{a.actionType}</span>
                      <span className="font-mono text-[10px] text-slate-400">
                        {new Date(a.recordedAt).toLocaleTimeString()}
                      </span>
                    </div>
                    <div className="text-[11px] text-slate-600">
                      {a.actorEmail} ({a.actorRole}) → <span className="font-mono">{a.targetId}</span>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
};
