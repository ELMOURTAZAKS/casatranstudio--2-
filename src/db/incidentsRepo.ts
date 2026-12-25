import { desc, eq } from 'drizzle-orm';
import { db } from './index.ts';
import { incidents } from './schema.ts';
import { compileSumoNetworkGraph } from '../server/sumoNetwork.ts';
import type { TransitRoute } from '../shared/types.ts';

export interface CorridorPreset {
  id: string;
  name: string;
  defaultSeverity: 'MODERATE' | 'HIGH' | 'CRITICAL';
  routePrefixes: string[];
  progressRange: [number, number];
}

export const INCIDENT_CORRIDOR_PRESETS: CorridorPreset[] = [
  {
    id: 'BLVD_MOHAMMED_V',
    name: 'Boulevard Mohammed V (L05 / L19 Corridor)',
    defaultSeverity: 'HIGH',
    routePrefixes: ['L05', 'L19', 'L07'],
    progressRange: [0.3, 0.65],
  },
  {
    id: 'AV_HASAN_II',
    name: 'Avenue Hassan II (L11 / L22 Hub)',
    defaultSeverity: 'MODERATE',
    routePrefixes: ['L11', 'L22', 'L09'],
    progressRange: [0.25, 0.6],
  },
  {
    id: 'CORNICHE_AIN_DIAB',
    name: 'Ain Diab Corniche Express (L38 / L90)',
    defaultSeverity: 'HIGH',
    routePrefixes: ['L38', 'L90', 'L20'],
    progressRange: [0.35, 0.75],
  },
  {
    id: 'ZERKTOUNI',
    name: 'Boulevard Zerktouni Cross Junction',
    defaultSeverity: 'CRITICAL',
    routePrefixes: ['L33', 'L55', 'L56'],
    progressRange: [0.35, 0.62],
  },
];

export function resolveCorridorTargets(routes: TransitRoute[], corridorId: string) {
  const preset =
    INCIDENT_CORRIDOR_PRESETS.find((c) => c.id === corridorId) ?? INCIDENT_CORRIDOR_PRESETS[0];
  const graph = compileSumoNetworkGraph(routes);

  const matchingRoutes = routes.filter((r) =>
    preset.routePrefixes.some(
      (p) => r.shortName.toUpperCase() === p || r.routeId.toUpperCase() === p
    )
  );
  const targetRoutes = matchingRoutes.length > 0 ? matchingRoutes : routes.slice(0, 2);
  const affectedRouteIds = targetRoutes.map((r) => r.routeId);
  const affectedEdgeIds: string[] = [];
  const detourEdgeIds: string[] = [];

  for (const r of targetRoutes) {
    const edges = graph.edgesByRoute[r.routeId] ?? [];
    const total = Math.max(100, r.totalLengthMeters);
    edges.forEach((edge, idx) => {
      const pct = edge.startDistM / total;
      if (pct >= preset.progressRange[0] && pct <= preset.progressRange[1]) {
        affectedEdgeIds.push(edge.edgeId, `${edge.edgeId}_REV`);
      } else if (idx > 0 && idx < edges.length - 1) {
        detourEdgeIds.push(edge.edgeId);
      }
    });
  }

  return {
    preset,
    affectedRouteIds,
    affectedEdgeIds: Array.from(new Set(affectedEdgeIds)),
    detourEdgeIds: Array.from(new Set(detourEdgeIds)).slice(0, 12),
  };
}

export async function triggerAndPersistIncident(params: {
  routes: TransitRoute[];
  corridorId: string;
  incidentType: 'BLOCKAGE' | 'SLOWDOWN' | 'SURGE';
  severity?: 'MODERATE' | 'HIGH' | 'CRITICAL';
  triggeredByUid?: string;
}) {
  const targets = resolveCorridorTargets(params.routes, params.corridorId);
  const severity = params.severity ?? targets.preset.defaultSeverity;
  const speedScale =
    params.incidentType === 'BLOCKAGE' ? 0.25 : params.incidentType === 'SLOWDOWN' ? 0.48 : 0.62;

  const incidentId = `INC_${targets.preset.id}_${Date.now()}`;

  const [created] = await db
    .insert(incidents)
    .values({
      incidentId,
      corridorId: targets.preset.id,
      corridorName: targets.preset.name,
      incidentType: params.incidentType,
      severity,
      speedScale,
      affectedRouteIds: JSON.stringify(targets.affectedRouteIds),
      affectedEdgeIds: JSON.stringify(targets.affectedEdgeIds),
      detourEdgeIds: JSON.stringify(targets.detourEdgeIds),
      reroutedBusIds: JSON.stringify([]),
      status: 'ACTIVE',
      triggeredByUid: params.triggeredByUid ?? null,
      triggeredAt: new Date(),
    })
    .returning();

  return {
    record: created,
    affectedRouteIds: targets.affectedRouteIds,
    affectedEdgeIds: targets.affectedEdgeIds,
    detourEdgeIds: targets.detourEdgeIds,
    speedScale,
  };
}

export async function listAllIncidents() {
  const rows = await db.select().from(incidents).orderBy(desc(incidents.triggeredAt)).limit(40);
  return rows.map((row) => ({
    ...row,
    affectedRouteIds: JSON.parse(row.affectedRouteIds || '[]') as string[],
    affectedEdgeIds: JSON.parse(row.affectedEdgeIds || '[]') as string[],
    detourEdgeIds: JSON.parse(row.detourEdgeIds || '[]') as string[],
    reroutedBusIds: JSON.parse(row.reroutedBusIds || '[]') as string[],
  }));
}

export async function resolveIncidentInPg(incidentId: string) {
  const [updated] = await db
    .update(incidents)
    .set({ status: 'RESOLVED', resolvedAt: new Date() })
    .where(eq(incidents.incidentId, incidentId))
    .returning();
  return updated ?? null;
}
