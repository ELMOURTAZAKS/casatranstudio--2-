import React from 'react';
import { useNavigate } from 'react-router-dom';
import { MLDiagnosticsView } from '../components/MLDiagnosticsView';
import { useTransit } from '../context/TransitStreamContext';
import { useWorkspaceStore } from '../store/useWorkspaceStore';

export const MlEnginePage: React.FC = () => {
  const navigate = useNavigate();
  const { snapshot } = useTransit();
  const { setSelectedBusId } = useWorkspaceStore();

  if (!snapshot) return null;

  return (
    <MLDiagnosticsView
      diagnostics={snapshot.mlDiagnostics}
      buses={snapshot.buses}
      onSelectBus={(id) => {
        setSelectedBusId(id);
        navigate('/live');
      }}
    />
  );
};
