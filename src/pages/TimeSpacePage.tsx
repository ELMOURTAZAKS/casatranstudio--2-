import React from 'react';
import { TimeSpaceView } from '../components/TimeSpaceView';
import { useTransit } from '../context/TransitStreamContext';
import { useWorkspaceStore } from '../store/useWorkspaceStore';

export const TimeSpacePage: React.FC = () => {
  const { snapshot } = useTransit();
  const { selectedRouteId, setSelectedRouteId } = useWorkspaceStore();

  if (!snapshot) return null;

  return (
    <TimeSpaceView
      routes={snapshot.routes}
      buses={snapshot.buses}
      history={snapshot.timeSpaceHistory}
      holdingEvents={snapshot.holdingEvents}
      selectedRouteId={selectedRouteId}
      onSelectRoute={(id) => setSelectedRouteId(id)}
    />
  );
};
