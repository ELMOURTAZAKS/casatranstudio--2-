import { createRoot } from 'react-dom/client';
import { BrowserRouter } from 'react-router-dom';
import { AuthProvider } from './context/AuthContext.tsx';
import { TransitStreamProvider } from './context/TransitStreamContext.tsx';
import App from './App.tsx';
import './index.css';

createRoot(document.getElementById('root')!).render(
  <BrowserRouter>
    <AuthProvider>
      <TransitStreamProvider>
        <App />
      </TransitStreamProvider>
    </AuthProvider>
  </BrowserRouter>
);
