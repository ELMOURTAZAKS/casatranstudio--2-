import React from 'react';
import { useNavigate } from 'react-router-dom';
import { AnalyticsView } from '../components/AnalyticsView';
import { useTransit } from '../context/TransitStreamContext';
import { useWorkspaceStore } from '../store/useWorkspaceStore';

export const AnalyticsPage: React.FC = () => {
  const navigate = useNavigate();
  const { snapshot, setHoldingPolicy, setTrafficScenario, setTrafficIntensity, refreshSnapshot } =
    useTransit();
  const { setSelectedRouteId, setSelectedBusId, setCpSatOpen } = useWorkspaceStore();

  if (!snapshot) return null;

  return (
    <AnalyticsView
      kpis={snapshot.kpis}
      routes={snapshot.routes}
      routePerformance={snapshot.routePerformance}
      bunchingTrend={snapshot.bunchingTrend}
      buses={snapshot.buses}
      holdingPolicy={snapshot.config.holdingPolicy}
      trafficScenario={snapshot.config.trafficScenario}
      onChangeHoldingPolicy={(policy) => void setHoldingPolicy(policy)}
      onApplyScenario={async (scenario, intensity) => {
        await setTrafficScenario(scenario);
        await setTrafficIntensity(intensity);
        await refreshSnapshot();
      }}
      onFocusRouteOnMap={(routeId) => {
        setSelectedRouteId(routeId);
        setSelectedBusId(null);
        navigate('/live');
      }}
      onSelectBusOnMap={(busId) => {
        setSelectedBusId(busId);
        navigate('/live');
      }}
      onOpenCpSatModal={() => {
        setCpSatOpen(true);
        navigate('/live');
      }}
    />
  );
};
