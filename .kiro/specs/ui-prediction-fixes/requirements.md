# Requirements: UI Prediction Fixes

## R1 — ETA formatting
The bus inspector roadmap must display predicted arrival times as human-readable durations (e.g. "4 min 28 s") not raw seconds or malformed clock strings. When CI90 uncertainty exceeds 50% of the ETA value, hide the CI90 field entirely.

## R2 — Roadmap stop detail
Each passed stop in the roadmap shows only: stop name, arrival time, departure time, dwell time, and delay badge. The estimated boarding/alighting line must be removed.

## R3 — Remove Dashboard page
The /dashboard route and NetworkHealthDashboardPage must be removed from App.tsx and both navigation lists in AppShell.

## R4 — Simplify Reports page
Replace the current ReportsPage with a focused "Network Summary" showing: top-5 worst lines by headway CV, last 10 simulation run KPIs, and holding mode breakdown. No trend chart.

## R5 — Scrollable lists
Any list that can exceed 5 items must render inside a container with max-h-64 overflow-y-auto so it never pushes page content.

## R6 — Admin user seed
A Spring ApplicationRunner seeds one ADMIN-role user (uid ADMIN_SEED_001, email admin@casabus.ma) into PostgreSQL on startup when no ADMIN exists.

## R7 — Bunching label
"99% bunch risk" must read "99% bunching probability".
