import React from 'react';
import { Navigate, Route, Routes } from 'react-router-dom';
import { AppShell } from './components/layout/AppShell';
import { RequireAuth } from './components/RequireAuth';
import { LiveNetworkPage } from './pages/LiveNetworkPage';
import { FleetPage } from './pages/FleetPage';
import { PlanningPage } from './pages/PlanningPage';
import { IncidentsPage } from './pages/IncidentsPage';
import { AnalyticsPage } from './pages/AnalyticsPage';
import { TimeSpacePage } from './pages/TimeSpacePage';
import { MlEnginePage } from './pages/MlEnginePage';
import { StudioPage } from './pages/StudioPage';
import { AdminPage } from './pages/AdminPage';
import { LoginPage } from './pages/LoginPage';
import { RegisterPage } from './pages/RegisterPage';
import { NotificationsPage } from './pages/NotificationsPage';
import { ReportsPage } from './pages/ReportsPage';

export default function App() {
  return (
    <Routes>
      {/* Public auth pages — full-screen, no AppShell */}
      <Route path="/login" element={<LoginPage />} />
      <Route path="/register" element={<RegisterPage />} />

      {/* All operational pages require auth */}
      <Route
        element={
          <RequireAuth>
            <AppShell />
          </RequireAuth>
        }
      >
        <Route path="/" element={<Navigate to="/live" replace />} />
        <Route path="/live" element={<LiveNetworkPage />} />
        <Route path="/fleet" element={<FleetPage />} />
        <Route path="/planning" element={<PlanningPage />} />
        <Route path="/incidents" element={<IncidentsPage />} />
        <Route path="/analytics" element={<AnalyticsPage />} />
        <Route path="/time-space" element={<TimeSpacePage />} />
        <Route path="/timespace" element={<Navigate to="/time-space" replace />} />
        <Route path="/ml" element={<MlEnginePage />} />
        <Route path="/studio" element={<StudioPage />} />
        <Route path="/admin" element={<AdminPage />} />
        <Route path="/notifications" element={<NotificationsPage />} />
        <Route path="/reports" element={<ReportsPage />} />
        <Route path="*" element={<Navigate to="/live" replace />} />
      </Route>
    </Routes>
  );
}
