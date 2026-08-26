import { lazy, Suspense, useEffect, useState, type ReactNode } from 'react';
import { Navigate, Route, Routes, useLocation } from 'react-router-dom';
import { restoreSession } from './lib/api';
import { useSessionStore } from './store/session';

const AuthScreen = lazy(() => import('./components/AuthScreen'));
const CanvasPage = lazy(() => import('./pages/CanvasPage'));
const PortalPage = lazy(() => import('./pages/PortalPage'));

function ProtectedRoute({ children }: { children: ReactNode }) {
  const token = useSessionStore((state) => state.accessToken);
  const location = useLocation();
  return token ? children : <Navigate to="/auth/login" replace state={{ from: location.pathname }} />;
}

function AuthRoute({ children }: { children: ReactNode }) {
  const token = useSessionStore((state) => state.accessToken);
  return token ? <Navigate to="/projects" replace /> : children;
}

export default function App() {
  const token = useSessionStore((state) => state.accessToken);
  const [sessionReady, setSessionReady] = useState(false);

  useEffect(() => {
    let active = true;
    void restoreSession().finally(() => { if (active) setSessionReady(true); });
    return () => { active = false; };
  }, []);

  useEffect(() => {
    const syncSession = (event: StorageEvent) => {
      if (event.key === 'uvb-session') void useSessionStore.persist.rehydrate();
    };
    window.addEventListener('storage', syncSession);
    return () => window.removeEventListener('storage', syncSession);
  }, []);

  if (!sessionReady) return <div className="loading-screen"><span className="loading-mark">F</span><p>正在恢复登录状态</p></div>;

  return (
    <div className="route-frame">
        <Suspense fallback={<div className="loading-screen"><span className="loading-mark">F</span><p>正在打开页面</p></div>}>
          <Routes>
            <Route path="/auth/login" element={<AuthRoute><AuthScreen mode="login" /></AuthRoute>} />
            <Route path="/auth/register" element={<AuthRoute><AuthScreen mode="register" /></AuthRoute>} />
            <Route path="/projects" element={<ProtectedRoute><PortalPage view="projects" /></ProtectedRoute>} />
            <Route path="/assets" element={<ProtectedRoute><PortalPage view="assets" /></ProtectedRoute>} />
            <Route path="/skills" element={<ProtectedRoute><PortalPage view="skills" /></ProtectedRoute>} />
            <Route path="/settings" element={<ProtectedRoute><PortalPage view="settings" /></ProtectedRoute>} />
            <Route path="/projects/:projectId/canvas" element={<ProtectedRoute><CanvasPage /></ProtectedRoute>} />
            <Route path="*" element={<Navigate to={token ? '/projects' : '/auth/login'} replace />} />
          </Routes>
        </Suspense>
    </div>
  );
}
